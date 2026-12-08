// Compatibility endpoints so existing scrobbler apps can send plays here.
//
//  * Last.fm / Audioscrobbler 2.0 protocol at  /2.0/   (Pano Scrobbler, Rocksky, foobar2000,
//    MusicBee, cmus/mpd scrobblers… anything that lets you set a custom "GNU FM" / Last.fm-compatible URL)
//  * ListenBrainz protocol at                   /1/     (Web Scrobbler browser extension, Navidrome,
//    Jellyfin, multi-scrobbler, Finale… anything with a custom ListenBrainz URL)
import express from 'express';
import { now } from '../db.js';
import { authenticate, randomToken } from '../auth.js';
import { insertScrobble, setNowPlaying, resolveTrack } from '../scrobbles.js';

/* ======================= Last.fm 2.0 ======================= */

const ERR = {
  4: 'Authentication failed',
  6: 'Invalid parameters',
  3: 'Invalid method',
  9: 'Invalid session key - please re-authenticate',
  14: 'This token has not been authorized',
  15: 'This token has expired',
};

const xmlEsc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));

function toXml(obj) {
  // Minimal JSON→XML for Last.fm-shaped responses: "@attr" becomes attributes, "#text" text content.
  const render = (name, value) => {
    if (Array.isArray(value)) return value.map((v) => render(name, v)).join('');
    if (value !== null && typeof value === 'object') {
      const attrs = value['@attr'] ? Object.entries(value['@attr']).map(([k, v]) => ` ${k}="${xmlEsc(v)}"`).join('') : '';
      const inner = Object.entries(value).filter(([k]) => k !== '@attr').map(([k, v]) => (k === '#text' ? xmlEsc(v) : render(k, v))).join('');
      return `<${name}${attrs}>${inner}</${name}>`;
    }
    return `<${name}>${xmlEsc(value ?? '')}</${name}>`;
  };
  return `<?xml version="1.0" encoding="utf-8"?>\n<lfm status="ok">${Object.entries(obj).map(([k, v]) => render(k, v)).join('')}</lfm>`;
}

export function lastfmRouter(db, config) {
  const r = express.Router();
  // auth.getToken tokens for the desktop "authorise in your browser" flow: token -> { userId, created }
  const pendingTokens = config.pendingTokens || new Map();

  const sessionUser = db.prepare(`SELECT u.* FROM scrobbler_sessions ss JOIN users u ON u.id = ss.user_id WHERE ss.session_key = ?`);
  const newSession = (userId, client) => {
    const key = randomToken(16);
    db.prepare('INSERT INTO scrobbler_sessions (session_key, user_id, client, created_at) VALUES (?, ?, ?, ?)').run(key, userId, client || '', now());
    return key;
  };

  async function handle(req, res) {
    const p = { ...req.query, ...(req.body || {}) };
    const json = p.format === 'json';
    const send = (obj) => (json ? res.json(obj) : res.type('text/xml').send(toXml(obj)));
    const fail = (code, status = 200) => {
      res.status(status);
      if (json) return res.json({ error: code, message: ERR[code] });
      return res.type('text/xml').send(`<?xml version="1.0" encoding="utf-8"?>\n<lfm status="failed"><error code="${code}">${ERR[code]}</error></lfm>`);
    };
    const needUser = () => {
      const u = p.sk ? sessionUser.get(String(p.sk)) : null;
      if (!u) fail(9, 403);
      return u;
    };
    const method = String(p.method || '').toLowerCase();

    switch (method) {
      case 'auth.getmobilesession': {
        const u = authenticate(db, p.username, p.password);
        if (!u) return fail(4, 403);
        return send({ session: { name: u.username, key: newSession(u.id, p.api_key), subscriber: 0 } });
      }
      case 'auth.gettoken': {
        const token = randomToken(16);
        pendingTokens.set(token, { userId: null, created: Date.now() });
        return send(json ? { token } : { token });
      }
      case 'auth.getsession': {
        const t = pendingTokens.get(String(p.token));
        if (!t || Date.now() - t.created > 3600_000) return fail(15, 403);
        if (!t.userId) return fail(14, 403);
        pendingTokens.delete(String(p.token));
        const u = db.prepare('SELECT * FROM users WHERE id = ?').get(t.userId);
        return send({ session: { name: u.username, key: newSession(u.id, p.api_key), subscriber: 0 } });
      }
      case 'track.scrobble': {
        const u = needUser();
        if (!u) return;
        const items = collectIndexed(p);
        if (!items.length) return fail(6, 400);
        let accepted = 0, ignored = 0;
        const out = items.map((it) => {
          const result = insertScrobble(db, u.id, {
            artist: it.artist, track: it.track, album: it.album, ts: Number(it.timestamp),
            durationMs: it.duration ? Number(it.duration) * 1000 : null, source: 'lastfm-api',
          });
          // Already-present scrobbles count as accepted, so clients don't retry forever.
          if (result === 'invalid') ignored++; else accepted++;
          return {
            artist: { '@attr': { corrected: '0' }, '#text': it.artist || '' },
            track: { '@attr': { corrected: '0' }, '#text': it.track || '' },
            album: { '@attr': { corrected: '0' }, '#text': it.album || '' },
            timestamp: String(it.timestamp || ''),
            ignoredMessage: { '@attr': { code: result === 'invalid' ? '1' : '0' }, '#text': '' },
          };
        });
        return send({ scrobbles: { '@attr': { accepted, ignored }, scrobble: out.length === 1 ? out[0] : out } });
      }
      case 'track.updatenowplaying': {
        const u = needUser();
        if (!u) return;
        if (!p.artist || !p.track) return fail(6, 400);
        setNowPlaying(db, u.id, { artist: p.artist, track: p.track, album: p.album, durationMs: p.duration ? Number(p.duration) * 1000 : null });
        return send({ nowplaying: { artist: { '#text': p.artist }, track: { '#text': p.track }, album: { '#text': p.album || '' } } });
      }
      case 'track.love':
      case 'track.unlove': {
        const u = needUser();
        if (!u) return;
        if (!p.artist || !p.track) return fail(6, 400);
        const { trackId } = resolveTrack(db, { artist: p.artist, track: p.track });
        if (method === 'track.love') db.prepare('INSERT OR IGNORE INTO loves (user_id, track_id, created_at) VALUES (?, ?, ?)').run(u.id, trackId, now());
        else db.prepare('DELETE FROM loves WHERE user_id = ? AND track_id = ?').run(u.id, trackId);
        return send({});
      }
      case 'user.getinfo': {
        const u = p.user ? db.prepare('SELECT * FROM users WHERE username_lower = ?').get(String(p.user).toLowerCase()) : (p.sk ? sessionUser.get(String(p.sk)) : null);
        if (!u) return fail(6, 404);
        const playcount = db.prepare('SELECT COUNT(*) AS n FROM scrobbles WHERE user_id = ?').get(u.id).n;
        return send({ user: { name: u.username, playcount: String(playcount), registered: { unixtime: String(u.created_at), '#text': String(u.created_at) }, url: `${config.publicUrl}/user/${u.username}` } });
      }
      default:
        return fail(3, 400);
    }
  }

  r.get('/', handle);
  r.post('/', handle);
  return r;
}

/** Turn artist[0]=..&track[0]=.. (or unindexed artist=..&track=..) into an array of plays. */
function collectIndexed(p) {
  const byIdx = new Map();
  for (const [key, value] of Object.entries(p)) {
    const m = /^(artist|track|album|timestamp|duration|albumArtist)\[(\d+)\]$/.exec(key);
    if (m) {
      const i = Number(m[2]);
      if (i > 49) continue;
      if (!byIdx.has(i)) byIdx.set(i, {});
      byIdx.get(i)[m[1]] = value;
    }
  }
  // Express's qs parser may have already turned artist[0] into arrays/objects.
  if (byIdx.size === 0 && (Array.isArray(p.artist) || (p.artist && typeof p.artist === 'object'))) {
    for (const k of ['artist', 'track', 'album', 'timestamp', 'duration']) {
      const v = p[k];
      if (!v || typeof v !== 'object') continue;
      for (const [i, val] of Object.entries(v)) {
        if (!byIdx.has(i)) byIdx.set(i, {});
        byIdx.get(i)[k] = val;
      }
    }
  }
  if (byIdx.size === 0 && p.artist && p.track) return [{ artist: p.artist, track: p.track, album: p.album, timestamp: p.timestamp, duration: p.duration }];
  return [...byIdx.entries()].sort((a, b) => Number(a[0]) - Number(b[0])).map(([, v]) => v);
}

/* ======================= ListenBrainz ======================= */

export function listenbrainzRouter(db) {
  const r = express.Router();
  const byToken = db.prepare('SELECT * FROM users WHERE api_token = ?');
  const tokenUser = (req) => {
    const m = /^Token\s+(\S+)/i.exec(req.headers.authorization || '');
    return m ? byToken.get(m[1]) : null;
  };

  r.get('/validate-token', (req, res) => {
    const token = req.query.token || (/^Token\s+(\S+)/i.exec(req.headers.authorization || '') || [])[1];
    const u = token ? byToken.get(String(token)) : null;
    if (!u) return res.json({ code: 200, message: 'Token invalid.', valid: false });
    res.json({ code: 200, message: 'Token valid.', valid: true, user_name: u.username });
  });

  r.post('/submit-listens', (req, res) => {
    const u = tokenUser(req);
    if (!u) return res.status(401).json({ code: 401, error: 'Invalid authorization token.' });
    const { listen_type: type, payload } = req.body || {};
    if (!['single', 'import', 'playing_now'].includes(type) || !Array.isArray(payload) || payload.length === 0) {
      return res.status(400).json({ code: 400, error: 'Invalid JSON document submitted.' });
    }
    for (const listen of payload) {
      const md = listen?.track_metadata || {};
      const info = md.additional_info || {};
      const durationMs = info.duration_ms || (info.duration ? info.duration * 1000 : null);
      if (type === 'playing_now') {
        setNowPlaying(db, u.id, { artist: md.artist_name, track: md.track_name, album: md.release_name, durationMs });
        continue;
      }
      insertScrobble(db, u.id, {
        artist: md.artist_name, track: md.track_name, album: md.release_name,
        ts: Number(listen.listened_at), durationMs, source: 'listenbrainz-api',
      }, { dedupeWindow: type === 'import' ? 60 : 0 });
    }
    res.json({ status: 'ok' });
  });

  return r;
}

export function approvePendingToken(config, token, userId) {
  const t = config.pendingTokens.get(String(token));
  if (!t || Date.now() - t.created > 3600_000) return false;
  t.userId = userId;
  return true;
}
