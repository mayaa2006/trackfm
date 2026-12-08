// Runs TrackFM's API inside the Android app: the same route code as the server
// (src/routes/api.js), with the phone's SQLite database behind it. The web UI calls
// window.TrackFMLocal.api(...) instead of fetch('/api/...').
import { apiRouter } from '../src/routes/api.js';
import { Response } from './shims/express.js';
import { bridgeDb } from './sqlite-bridge.js';
import { transaction, now } from '../src/db.js';
import { USERNAME_RE, randomToken } from '../src/auth.js';

export function createLocalApi(native, { onImportProgress } = {}) {
  const db = bridgeDb(native);
  const config = {
    local: true,
    asyncImport: true,
    onImportProgress,
    allowSignups: false,
    publicUrl: '',
    maxUploadMb: 4096,
  };
  const spotify = { enabled: false };
  const artwork = { resolve: async () => null }; // artwork is served natively at /api/art/*
  const router = apiRouter(db, config, spotify, artwork);
  const currentUser = () => db.prepare('SELECT * FROM users ORDER BY id LIMIT 1').get() || null;

  // Phone-only endpoints: there's one person and no passwords.
  const localRoutes = {
    'POST /local/setup': (body) => {
      if (currentUser()) return [409, { error: 'Already set up.' }];
      const name = String(body?.username || '').trim();
      if (!USERNAME_RE.test(name)) return [400, { error: 'Names are 2–30 characters: letters, numbers, _ and -.' }];
      db.prepare(`INSERT INTO users (username, username_lower, password_hash, api_token, created_at) VALUES (?, ?, '', ?, ?)`)
        .run(name, name.toLowerCase(), randomToken(), now());
      return [201, { ok: true }];
    },
    'POST /local/rename': (body) => {
      const u = currentUser();
      const name = String(body?.username || '').trim();
      if (!u) return [400, { error: 'Not set up yet.' }];
      if (!USERNAME_RE.test(name)) return [400, { error: 'Names are 2–30 characters: letters, numbers, _ and -.' }];
      db.prepare('UPDATE users SET username = ?, username_lower = ? WHERE id = ?').run(name, name.toLowerCase(), u.id);
      return [200, { ok: true }];
    },
    'POST /local/clear-history': () => {
      const u = currentUser();
      if (u) {
        transaction(db, () => {
          db.prepare('DELETE FROM scrobbles WHERE user_id = ?').run(u.id);
          db.prepare('DELETE FROM imports WHERE user_id = ?').run(u.id);
          db.prepare('DELETE FROM now_playing WHERE user_id = ?').run(u.id);
        });
      }
      return [200, { ok: true }];
    },
  };

  /** Returns { status, data, headers }. `body` may be a plain object or FormData (for uploads). */
  async function api(path, { method = 'GET', body } = {}) {
    const url = new URL(path, 'https://trackfm.local/');
    const local = localRoutes[`${method} ${url.pathname}`];
    if (local) {
      const [status, data] = local(body);
      return { status, data, headers: {} };
    }

    const req = {
      method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: {},
      body: {}, files: [], params: {}, user: currentUser(),
    };
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      for (const [k, v] of body.entries()) {
        if (typeof v === 'object' && v && 'arrayBuffer' in v) {
          req.files.push({ originalname: v.name, buffer: asBuffer(new Uint8Array(await v.arrayBuffer())) });
        } else {
          req.body[k] = v;
        }
      }
    } else if (body !== undefined) {
      req.body = body;
    }

    const res = new Response();
    try {
      await router.handle(req, res);
    } catch (err) {
      const status = err.status || 500;
      if (status >= 500) console.error(err);
      return { status, data: { error: status >= 500 ? `Something went wrong: ${err.message}` : err.message }, headers: {} };
    }
    return { status: res.statusCode, data: res.body, headers: res.headers };
  }

  return { api, db, currentUser };
}

/** Uint8Array with Buffer's toString('utf8'), which the importer uses. */
function asBuffer(u8) {
  u8.toString = (enc) => (enc === undefined || /^utf-?8$/i.test(enc) ? new TextDecoder().decode(u8) : Uint8Array.prototype.toString.call(u8));
  return u8;
}

if (typeof window !== 'undefined' && window.TrackFMNative) {
  window.TrackFMLocal = createLocalApi(window.TrackFMNative, {
    onImportProgress: (p) => window.dispatchEvent(new CustomEvent('trackfm:import-progress', { detail: p })),
  });
}
