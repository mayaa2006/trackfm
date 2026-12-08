import express from 'express';
import multer from 'multer';
import { now, transaction } from '../db.js';
import {
  authenticate, createUser, startSession, endSession, requireUser, publicUser,
  hashPassword, verifyPassword, randomToken,
} from '../auth.js';
import { insertScrobble, resolveTrack, cleanName } from '../scrobbles.js';
import * as S from '../stats.js';
import { importSpotifyHistory, importSpotifyHistoryAsync, deleteImport, parseImportOptions } from '../import/run.js';

const wrap = (fn) => (req, res, next) => {
  try {
    const out = fn(req, res, next);
    if (out && typeof out.catch === 'function') out.catch(next);
  } catch (err) { next(err); }
};

export function apiRouter(db, config, spotify, artwork) {
  const r = express.Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 100 },
  });

  const getUserByName = db.prepare('SELECT * FROM users WHERE username_lower = ?');

  /** Resolve :name to a user the viewer is allowed to see, or send an error. */
  function viewable(req, res) {
    const u = getUserByName.get(String(req.params.name).toLowerCase());
    if (!u) { res.status(404).json({ error: 'No such user.' }); return null; }
    if (u.is_private && req.user?.id !== u.id) {
      res.status(403).json({ error: `${u.username}'s profile is private.`, user: publicUser(u) });
      return null;
    }
    return u;
  }

  /* ---------------- accounts ---------------- */

  r.post('/register', wrap((req, res) => {
    if (!config.allowSignups && db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0) {
      return res.status(403).json({ error: 'Sign-ups are closed on this server.' });
    }
    const id = createUser(db, String(req.body.username || '').trim(), String(req.body.password || ''));
    startSession(db, res, id, config.secureCookies);
    res.status(201).json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)) });
  }));

  r.post('/login', wrap((req, res) => {
    const user = authenticate(db, req.body.username, req.body.password);
    if (!user) return res.status(401).json({ error: 'Wrong username or password.' });
    startSession(db, res, user.id, config.secureCookies);
    res.json({ user: publicUser(user) });
  }));

  r.post('/logout', (req, res) => { endSession(db, req, res); res.json({ ok: true }); });

  r.get('/me', (req, res) => {
    const base = { config: { spotifyLive: spotify.enabled, allowSignups: config.allowSignups, publicUrl: config.publicUrl, local: !!config.local } };
    if (!req.user) return res.json({ user: null, ...base });
    const link = db.prepare('SELECT display_name, last_played_ms, last_error, created_at FROM spotify_links WHERE user_id = ?').get(req.user.id);
    res.json({
      user: publicUser(req.user),
      apiToken: req.user.api_token,
      spotify: link ? { displayName: link.display_name, lastPlayedMs: link.last_played_ms, lastError: link.last_error, connectedAt: link.created_at } : null,
      ...base,
    });
  });

  r.patch('/me', requireUser, (req, res) => {
    const bio = req.body.bio !== undefined ? String(req.body.bio).slice(0, 1000) : req.user.bio;
    const isPrivate = req.body.isPrivate !== undefined ? (req.body.isPrivate ? 1 : 0) : req.user.is_private;
    db.prepare('UPDATE users SET bio = ?, is_private = ? WHERE id = ?').run(bio, isPrivate, req.user.id);
    res.json({ ok: true });
  });

  r.post('/me/password', requireUser, (req, res) => {
    if (!verifyPassword(String(req.body.current || ''), req.user.password_hash)) return res.status(400).json({ error: 'Current password is wrong.' });
    const next = String(req.body.next || '');
    if (next.length < 8) return res.status(400).json({ error: 'Passwords must be at least 8 characters.' });
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(next), req.user.id);
    res.json({ ok: true });
  });

  r.post('/me/token', requireUser, (req, res) => {
    const token = randomToken();
    db.prepare('UPDATE users SET api_token = ? WHERE id = ?').run(token, req.user.id);
    db.prepare('DELETE FROM scrobbler_sessions WHERE user_id = ?').run(req.user.id);
    res.json({ apiToken: token });
  });

  r.post('/me/delete', requireUser, (req, res) => {
    if (!verifyPassword(String(req.body.password || ''), req.user.password_hash)) return res.status(400).json({ error: 'Password is wrong.' });
    endSession(db, req, res);
    db.prepare('DELETE FROM users WHERE id = ?').run(req.user.id);
    res.json({ ok: true });
  });

  /** Delete every scrobble, keeping the account. */
  r.post('/me/clear-history', requireUser, (req, res) => {
    if (!verifyPassword(String(req.body.password || ''), req.user.password_hash)) return res.status(400).json({ error: 'Password is wrong.' });
    transaction(db, () => {
      db.prepare('DELETE FROM scrobbles WHERE user_id = ?').run(req.user.id);
      db.prepare('DELETE FROM imports WHERE user_id = ?').run(req.user.id);
    });
    res.json({ ok: true });
  });

  /* ---------------- profiles & library ---------------- */

  r.get('/users/:name', (req, res) => {
    const u = viewable(req, res);
    if (!u) return;
    const counts = db.prepare(`SELECT
      (SELECT COUNT(*) FROM follows WHERE followee_id = ?) AS followers,
      (SELECT COUNT(*) FROM follows WHERE follower_id = ?) AS following,
      (SELECT COUNT(*) FROM loves WHERE user_id = ?) AS loved`).get(u.id, u.id, u.id);
    const viewer = req.user;
    res.json({
      user: publicUser(u),
      totals: S.totals(db, u.id, S.parsePeriod({ period: 'overall' })),
      nowPlaying: S.nowPlaying(db, u.id),
      ...counts,
      isMe: viewer?.id === u.id,
      isFollowing: viewer ? !!db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?').get(viewer.id, u.id) : false,
      compatibility: viewer && viewer.id !== u.id ? S.compatibility(db, viewer.id, u.id) : null,
    });
  });

  r.get('/users/:name/recent', (req, res) => {
    const u = viewable(req, res);
    if (!u) return;
    const pg = S.paging(req.query, 50, 200);
    const range = req.query.period || req.query.from || req.query.to ? S.parsePeriod(req.query) : {};
    const out = S.recentTracks(db, u.id, pg, { ...range, viewerId: req.user?.id });
    res.json({ ...out, page: pg.page, limit: pg.limit, nowPlaying: pg.page === 1 ? S.nowPlaying(db, u.id) : null });
  });

  r.get('/users/:name/top/:kind', (req, res) => {
    const u = viewable(req, res);
    if (!u) return;
    const fn = { artists: S.topArtists, albums: S.topAlbums, tracks: S.topTracks }[req.params.kind];
    if (!fn) return res.status(404).json({ error: 'Unknown chart.' });
    const range = S.parsePeriod(req.query);
    const pg = S.paging(req.query, 50, 1000);
    res.json({ items: fn(db, u.id, range, pg), range, page: pg.page, limit: pg.limit });
  });

  r.get('/users/:name/stats', (req, res) => {
    const u = viewable(req, res);
    if (!u) return;
    const range = S.parsePeriod(req.query);
    const tz = Number(req.query.tz) || 0;
    const years = db.prepare(`SELECT strftime('%Y', ts, 'unixepoch') AS year, COUNT(*) AS plays FROM scrobbles
      WHERE user_id = ? GROUP BY year ORDER BY year`).all(u.id);
    res.json({
      range,
      totals: S.totals(db, u.id, range),
      daily: S.dailyCounts(db, u.id, range, tz),
      clock: S.listeningClock(db, u.id, range, tz),
      newArtists: S.newArtists(db, u.id, range),
      years,
      sources: db.prepare('SELECT source, COUNT(*) AS plays FROM scrobbles WHERE user_id = ? AND ts BETWEEN ? AND ? GROUP BY source ORDER BY plays DESC')
        .all(u.id, range.from, range.to),
    });
  });

  r.get('/users/:name/loved', (req, res) => {
    const u = viewable(req, res);
    if (!u) return;
    const pg = S.paging(req.query, 50, 200);
    res.json({ ...S.lovedTracks(db, u.id, pg), page: pg.page, limit: pg.limit });
  });

  r.get('/users/:name/:rel', (req, res, next) => {
    if (req.params.rel !== 'followers' && req.params.rel !== 'following') return next();
    const u = viewable(req, res);
    if (!u) return;
    const sql = req.params.rel === 'followers'
      ? 'SELECT u.username FROM follows f JOIN users u ON u.id = f.follower_id WHERE f.followee_id = ? ORDER BY f.created_at DESC'
      : 'SELECT u.username FROM follows f JOIN users u ON u.id = f.followee_id WHERE f.follower_id = ? ORDER BY f.created_at DESC';
    res.json({ items: db.prepare(sql).all(u.id) });
  });

  r.post('/users/:name/follow', requireUser, (req, res) => {
    const u = getUserByName.get(String(req.params.name).toLowerCase());
    if (!u) return res.status(404).json({ error: 'No such user.' });
    if (u.id === req.user.id) return res.status(400).json({ error: "You can't follow yourself." });
    db.prepare('INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)').run(req.user.id, u.id, now());
    res.json({ ok: true });
  });

  r.delete('/users/:name/follow', requireUser, (req, res) => {
    const u = getUserByName.get(String(req.params.name).toLowerCase());
    if (u) db.prepare('DELETE FROM follows WHERE follower_id = ? AND followee_id = ?').run(req.user.id, u.id);
    res.json({ ok: true });
  });

  /** What the people you follow are listening to. */
  r.get('/feed', requireUser, (req, res) => {
    const people = db.prepare(`SELECT u.id, u.username FROM follows f JOIN users u ON u.id = f.followee_id
      WHERE f.follower_id = ? AND u.is_private = 0`).all(req.user.id);
    const latest = db.prepare(`SELECT s.ts, t.title AS track, a.name AS artist FROM scrobbles s
      JOIN tracks t ON t.id = s.track_id JOIN artists a ON a.id = s.artist_id
      WHERE s.user_id = ? ORDER BY s.ts DESC LIMIT 1`);
    const items = people.map((p) => ({ username: p.username, nowPlaying: S.nowPlaying(db, p.id), latest: latest.get(p.id) || null }))
      .sort((a, b) => (b.nowPlaying ? 1e12 : b.latest?.ts || 0) - (a.nowPlaying ? 1e12 : a.latest?.ts || 0));
    res.json({ items });
  });

  /* ---------------- scrobbling from the web UI ---------------- */

  r.post('/scrobbles', requireUser, (req, res) => {
    const ts = req.body.ts ? Number(req.body.ts) : now();
    const result = insertScrobble(db, req.user.id, {
      artist: req.body.artist, track: req.body.track, album: req.body.album, ts, source: 'manual',
    });
    if (result === 'invalid') return res.status(400).json({ error: 'Artist and track are required, and the time must not be in the future.' });
    res.status(result === 'inserted' ? 201 : 200).json({ result });
  });

  r.delete('/scrobbles/:id', requireUser, (req, res) => {
    const out = db.prepare('DELETE FROM scrobbles WHERE id = ? AND user_id = ?').run(Number(req.params.id), req.user.id);
    if (!out.changes) return res.status(404).json({ error: 'No such scrobble.' });
    res.json({ ok: true });
  });

  /** Fix a scrobble's artist/track/album (e.g. a typo or a bad tag). */
  r.patch('/scrobbles/:id', requireUser, (req, res) => {
    const s = db.prepare(`SELECT s.id, a.name AS artist, t.title AS track, al.title AS album FROM scrobbles s
      JOIN tracks t ON t.id = s.track_id JOIN artists a ON a.id = s.artist_id LEFT JOIN albums al ON al.id = s.album_id
      WHERE s.id = ? AND s.user_id = ?`).get(Number(req.params.id), req.user.id);
    if (!s) return res.status(404).json({ error: 'No such scrobble.' });
    const artist = cleanName(req.body.artist ?? s.artist);
    const track = cleanName(req.body.track ?? s.track);
    const album = req.body.album !== undefined ? cleanName(req.body.album) : s.album;
    if (!artist || !track) return res.status(400).json({ error: 'Artist and track are required.' });
    const ids = resolveTrack(db, { artist, track, album });
    try {
      db.prepare('UPDATE scrobbles SET artist_id = ?, track_id = ?, album_id = ? WHERE id = ?').run(ids.artistId, ids.trackId, ids.albumId, s.id);
    } catch {
      return res.status(409).json({ error: 'You already have a scrobble of that track at the same time.' });
    }
    res.json({ ok: true });
  });

  r.post('/love', requireUser, (req, res) => {
    if (!cleanName(req.body.artist) || !cleanName(req.body.track)) return res.status(400).json({ error: 'Artist and track are required.' });
    const { trackId } = resolveTrack(db, { artist: req.body.artist, track: req.body.track });
    if (req.body.loved === false) db.prepare('DELETE FROM loves WHERE user_id = ? AND track_id = ?').run(req.user.id, trackId);
    else db.prepare('INSERT OR IGNORE INTO loves (user_id, track_id, created_at) VALUES (?, ?, ?)').run(req.user.id, trackId, now());
    res.json({ ok: true, loved: req.body.loved !== false });
  });

  /* ---------------- catalog pages ---------------- */

  r.get('/artist/:artist', (req, res) => {
    const a = S.findArtist(db, req.params.artist);
    if (!a) return res.status(404).json({ error: 'Nobody here has scrobbled that artist yet.' });
    const uid = req.user?.id;
    const all = S.parsePeriod({ period: 'overall' });
    res.json({
      artist: a,
      stats: S.entityStats(db, 'artist_id', a.id, uid),
      topTracks: S.topTracks(db, null, all, { limit: 10, offset: 0 }, { artistId: a.id }),
      topAlbums: S.topAlbums(db, null, all, { limit: 8, offset: 0 }, { artistId: a.id }),
      myTopTracks: uid ? S.topTracks(db, uid, all, { limit: 10, offset: 0 }, { artistId: a.id }) : [],
      similar: S.similarArtists(db, a.id),
      tags: S.artistTags(db, a.id, uid),
      topListeners: S.topListeners(db, 'artist_id', a.id),
      myDaily: uid ? S.dailyCounts(db, uid, all, Number(req.query.tz) || 0, { artistId: a.id }) : [],
    });
  });

  r.get('/artist/:artist/track/:track', (req, res) => {
    const a = S.findArtist(db, req.params.artist);
    const t = a && S.findTrack(db, a.id, req.params.track);
    if (!t) return res.status(404).json({ error: 'Nobody here has scrobbled that track yet.' });
    const uid = req.user?.id;
    const albums = db.prepare(`SELECT al.title AS name, COUNT(*) AS plays FROM scrobbles s JOIN albums al ON al.id = s.album_id
      WHERE s.track_id = ? GROUP BY al.id ORDER BY plays DESC LIMIT 5`).all(t.id);
    res.json({
      artist: a, track: t, albums,
      stats: S.entityStats(db, 'track_id', t.id, uid),
      loved: uid ? !!db.prepare('SELECT 1 FROM loves WHERE user_id = ? AND track_id = ?').get(uid, t.id) : false,
      topListeners: S.topListeners(db, 'track_id', t.id),
      myRecent: uid ? S.recentTracks(db, uid, { limit: 20, offset: 0 }, { trackId: t.id }).items : [],
      myDaily: uid ? S.dailyCounts(db, uid, S.parsePeriod({ period: 'overall' }), Number(req.query.tz) || 0, { trackId: t.id }) : [],
    });
  });

  r.get('/artist/:artist/album/:album', (req, res) => {
    const a = S.findArtist(db, req.params.artist);
    const al = a && S.findAlbum(db, a.id, req.params.album);
    if (!al) return res.status(404).json({ error: 'Nobody here has scrobbled that album yet.' });
    const uid = req.user?.id;
    const tracks = db.prepare(`SELECT t.title AS name, COUNT(*) AS plays,
        SUM(CASE WHEN s.user_id = ? THEN 1 ELSE 0 END) AS myPlays
      FROM scrobbles s JOIN tracks t ON t.id = s.track_id WHERE s.album_id = ? GROUP BY t.id ORDER BY plays DESC`).all(uid ?? -1, al.id);
    res.json({ artist: a, album: al, tracks, stats: S.entityStats(db, 'album_id', al.id, uid), topListeners: S.topListeners(db, 'album_id', al.id) });
  });

  r.post('/artist/:artist/tags', requireUser, (req, res) => {
    const a = S.findArtist(db, req.params.artist);
    if (!a) return res.status(404).json({ error: 'Unknown artist.' });
    const tag = String(req.body.tag || '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!tag) return res.status(400).json({ error: 'Tag is empty.' });
    db.prepare('INSERT OR IGNORE INTO artist_tags (user_id, artist_id, tag, created_at) VALUES (?, ?, ?, ?)').run(req.user.id, a.id, tag, now());
    res.json(S.artistTags(db, a.id, req.user.id));
  });

  r.delete('/artist/:artist/tags/:tag', requireUser, (req, res) => {
    const a = S.findArtist(db, req.params.artist);
    if (a) db.prepare('DELETE FROM artist_tags WHERE user_id = ? AND artist_id = ? AND tag = ?').run(req.user.id, a.id, req.params.tag);
    res.json(a ? S.artistTags(db, a.id, req.user.id) : { all: [], mine: [] });
  });

  r.get('/tag/:tag', (req, res) => {
    res.json({ tag: req.params.tag, artists: S.tagArtists(db, String(req.params.tag).toLowerCase()) });
  });

  r.get('/charts', (req, res) => {
    const range = S.parsePeriod(req.query);
    const pg = { limit: 50, offset: 0 };
    // Private users are excluded from instance-wide charts.
    const visible = db.prepare('SELECT COUNT(*) AS n FROM users WHERE is_private = 1').get().n === 0;
    const users = db.prepare(`SELECT u.username, COUNT(*) AS plays FROM scrobbles s JOIN users u ON u.id = s.user_id
      WHERE u.is_private = 0 AND s.ts BETWEEN ? AND ? GROUP BY u.id ORDER BY plays DESC LIMIT 20`).all(range.from, range.to);
    const tags = db.prepare('SELECT tag, COUNT(*) AS n FROM artist_tags GROUP BY tag ORDER BY n DESC LIMIT 30').all();
    res.json({
      range,
      artists: visible ? S.topArtists(db, null, range, pg) : publicOnly(db, 'artists', range),
      tracks: visible ? S.topTracks(db, null, range, pg) : publicOnly(db, 'tracks', range),
      users, tags,
    });
  });

  r.get('/search', (req, res) => {
    const q = String(req.query.q || '').trim();
    if (q.length < 1) return res.json({ artists: [], tracks: [], albums: [], users: [] });
    res.json(S.search(db, q));
  });

  /* ---------------- artwork ---------------- */

  // GET /api/art/album?artist=…&name=…&size=small|large → redirect to the image, or 404.
  r.get('/art/:kind', wrap(async (req, res) => {
    const kind = req.params.kind;
    const artist = String(req.query.artist || '').slice(0, 300);
    const name = String(req.query.name || '').slice(0, 300);
    let found = null;
    if (kind === 'track') {
      const a = S.findArtist(db, artist);
      const t = a && S.findTrack(db, a.id, name);
      found = await artwork.resolve('track', { artist, name, spotifyUri: t?.spotifyUri });
      if (!found && t) {
        // Fall back to the cover of the album this track is most often scrobbled from.
        const al = db.prepare(`SELECT al.title FROM scrobbles s JOIN albums al ON al.id = s.album_id
          WHERE s.track_id = ? GROUP BY al.id ORDER BY COUNT(*) DESC LIMIT 1`).get(t.id);
        if (al) found = await artwork.resolve('album', { artist, name: al.title });
      }
    } else if (kind === 'album' || kind === 'artist') {
      found = await artwork.resolve(kind, { artist, name });
    } else {
      return res.status(404).json({ error: 'Unknown artwork kind.' });
    }
    if (!found) {
      res.set('Cache-Control', 'public, max-age=3600');
      return res.status(404).json({ error: 'No artwork found.' });
    }
    res.set('Cache-Control', 'public, max-age=86400');
    res.redirect(302, req.query.size === 'large' ? found.large || found.small : found.small);
  }));

  /* ---------------- Spotify data import ---------------- */

  r.post('/import/spotify', requireUser, upload.array('files'), wrap(async (req, res) => {
    if (!req.files?.length) return res.status(400).json({ error: 'Choose at least one file to upload.' });
    const files = req.files.map((f) => ({ name: f.originalname, buffer: f.buffer }));
    const options = parseImportOptions(req.body);
    const result = config.asyncImport
      ? await importSpotifyHistoryAsync(db, req.user.id, files, options, { onProgress: config.onImportProgress })
      : importSpotifyHistory(db, req.user.id, files, options);
    res.json(result);
  }));

  r.get('/imports', requireUser, (req, res) => {
    const items = db.prepare('SELECT * FROM imports WHERE user_id = ? ORDER BY created_at DESC').all(req.user.id)
      .map((i) => ({ ...i, filenames: JSON.parse(i.filenames), options: JSON.parse(i.options) }));
    res.json({ items });
  });

  r.delete('/imports/:id', requireUser, (req, res) => {
    if (!deleteImport(db, req.user.id, Number(req.params.id))) return res.status(404).json({ error: 'No such import.' });
    res.json({ ok: true });
  });

  /* ---------------- export ---------------- */

  r.get('/export', requireUser, (req, res) => {
    const rows = db.prepare(`SELECT s.ts, a.name AS artist, t.title AS track, al.title AS album, s.ms_played, s.source
      FROM scrobbles s JOIN tracks t ON t.id = s.track_id JOIN artists a ON a.id = s.artist_id
      LEFT JOIN albums al ON al.id = s.album_id WHERE s.user_id = ? ORDER BY s.ts`).all(req.user.id);
    const stamp = new Date().toISOString().slice(0, 10);
    if (req.query.format === 'json') {
      res.setHeader('Content-Disposition', `attachment; filename="trackfm-${req.user.username}-${stamp}.json"`);
      return res.json(rows.map((r) => ({ ...r, date: new Date(r.ts * 1000).toISOString() })));
    }
    const esc = (v) => (v == null ? '' : /[",\n\r]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const lines = ['timestamp,date_utc,artist,track,album,ms_played,source'];
    for (const r of rows) lines.push([r.ts, new Date(r.ts * 1000).toISOString(), r.artist, r.track, r.album, r.ms_played, r.source].map(esc).join(','));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="trackfm-${req.user.username}-${stamp}.csv"`);
    res.send(lines.join('\n') + '\n');
  });

  /* ---------------- Spotify live scrobbling ---------------- */

  r.get('/spotify/connect', (req, res) => {
    if (!req.user) return res.redirect('/login');
    if (!spotify.enabled) return res.status(400).send('Spotify live scrobbling is not configured on this server.');
    res.redirect(spotify.authorizeUrl(req.user.id));
  });

  r.get('/spotify/callback', wrap(async (req, res) => {
    if (!req.user) return res.redirect('/login');
    try {
      await spotify.handleCallback(req.user.id, req.query);
      res.redirect('/settings?spotify=connected');
    } catch (err) {
      res.redirect('/settings?spotify=error&message=' + encodeURIComponent(err.message));
    }
  }));

  r.post('/spotify/sync', requireUser, wrap(async (req, res) => {
    const added = await spotify.syncUser(req.user.id);
    res.json({ added });
  }));

  r.delete('/spotify', requireUser, (req, res) => {
    db.prepare('DELETE FROM spotify_links WHERE user_id = ?').run(req.user.id);
    res.json({ ok: true });
  });

  r.use((req, res) => res.status(404).json({ error: 'Not found.' }));
  return r;
}

function publicOnly(db, kind, { from, to }) {
  if (kind === 'artists') {
    return db.prepare(`SELECT a.id, a.name, COUNT(*) AS plays, COUNT(DISTINCT s.user_id) AS listeners
      FROM scrobbles s JOIN artists a ON a.id = s.artist_id JOIN users u ON u.id = s.user_id
      WHERE u.is_private = 0 AND s.ts BETWEEN ? AND ? GROUP BY a.id ORDER BY plays DESC LIMIT 50`).all(from, to);
  }
  return db.prepare(`SELECT t.id, t.title AS name, a.name AS artist, COUNT(*) AS plays, COUNT(DISTINCT s.user_id) AS listeners
    FROM scrobbles s JOIN tracks t ON t.id = s.track_id JOIN artists a ON a.id = s.artist_id JOIN users u ON u.id = s.user_id
    WHERE u.is_private = 0 AND s.ts BETWEEN ? AND ? GROUP BY t.id ORDER BY plays DESC LIMIT 50`).all(from, to);
}
