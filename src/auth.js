import crypto from 'node:crypto';
import { now } from './db.js';

const SESSION_COOKIE = 'trackfm_session';
const SESSION_DAYS = 60;

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password, stored) {
  const [scheme, saltB64, hashB64] = String(stored).split('$');
  if (scheme !== 'scrypt') return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = crypto.scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

export const randomToken = (bytes = 24) => crypto.randomBytes(bytes).toString('hex');

export const USERNAME_RE = /^[A-Za-z0-9_-]{2,30}$/;

export function createUser(db, username, password) {
  if (!USERNAME_RE.test(username || '')) {
    throw Object.assign(new Error('Usernames are 2–30 characters: letters, numbers, _ and -.'), { status: 400 });
  }
  if (!password || password.length < 8) {
    throw Object.assign(new Error('Passwords must be at least 8 characters.'), { status: 400 });
  }
  if (db.prepare('SELECT 1 FROM users WHERE username_lower = ?').get(username.toLowerCase())) {
    throw Object.assign(new Error('That username is taken.'), { status: 409 });
  }
  const res = db.prepare(`INSERT INTO users (username, username_lower, password_hash, api_token, created_at)
    VALUES (?, ?, ?, ?, ?)`).run(username, username.toLowerCase(), hashPassword(password), randomToken(), now());
  return Number(res.lastInsertRowid);
}

export function authenticate(db, username, password) {
  const user = db.prepare('SELECT * FROM users WHERE username_lower = ?').get(String(username || '').toLowerCase());
  if (!user || !verifyPassword(String(password || ''), user.password_hash)) return null;
  return user;
}

export function startSession(db, res, userId, secure) {
  const token = randomToken(32);
  const t = now();
  db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(token, userId, t, t + SESSION_DAYS * 86400);
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure, maxAge: SESSION_DAYS * 86400 * 1000, path: '/',
  });
}

export function endSession(db, req, res) {
  const token = readCookie(req, SESSION_COOKIE);
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.clearCookie(SESSION_COOKIE, { path: '/' });
}

function readCookie(req, name) {
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

/** Express middleware: sets req.user from the session cookie. */
export function sessionMiddleware(db) {
  const find = db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND s.expires_at > ?`);
  return (req, _res, next) => {
    const token = readCookie(req, SESSION_COOKIE);
    req.user = token ? find.get(token, now()) || null : null;
    next();
  };
}

export function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Please log in.' });
  next();
}

/** Blocks cross-site form posts: state-changing requests must come from our own pages. */
export function sameOriginOnly(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (origin && new URL(origin).host !== req.headers.host) {
    return res.status(403).json({ error: 'Cross-origin request refused.' });
  }
  next();
}

export function publicUser(u) {
  return { id: u.id, username: u.username, bio: u.bio, isPrivate: !!u.is_private, createdAt: u.created_at };
}
