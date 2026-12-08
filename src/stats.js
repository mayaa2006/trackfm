// Read-side queries: charts, history, listening stats, catalog pages.
import { now } from './db.js';

const DAY = 86400;

/** Turn ?period=7day|1month|3month|6month|12month|overall|2023 or ?from=&to= into a time range. */
export function parsePeriod(q = {}) {
  const t = now();
  if (q.from || q.to) {
    const from = Number(q.from) || 0;
    const to = Number(q.to) || t;
    return { from, to, label: 'custom' };
  }
  const p = String(q.period || '7day');
  if (/^\d{4}$/.test(p)) {
    const y = Number(p);
    return { from: Date.UTC(y, 0, 1) / 1000, to: Date.UTC(y + 1, 0, 1) / 1000 - 1, label: p };
  }
  const days = { '7day': 7, '1month': 30, '3month': 90, '6month': 180, '12month': 365 }[p];
  if (days) return { from: t - days * DAY, to: t, label: p };
  return { from: 0, to: t + 300, label: 'overall' };
}

export function paging(q, defLimit = 50, maxLimit = 1000) {
  const limit = Math.min(maxLimit, Math.max(1, Number(q.limit) || defLimit));
  const page = Math.max(1, Number(q.page) || 1);
  return { limit, offset: (page - 1) * limit, page };
}

// userId may be null for instance-wide ("global") charts.
const userClause = (userId) => (userId == null ? '1=1' : 's.user_id = ?');
const userArgs = (userId) => (userId == null ? [] : [userId]);

export function topArtists(db, userId, { from, to }, { limit, offset }) {
  return db.prepare(`SELECT a.id, a.name, COUNT(*) AS plays, COUNT(DISTINCT s.user_id) AS listeners
    FROM scrobbles s JOIN artists a ON a.id = s.artist_id
    WHERE ${userClause(userId)} AND s.ts BETWEEN ? AND ?
    GROUP BY a.id ORDER BY plays DESC, a.name LIMIT ? OFFSET ?`)
    .all(...userArgs(userId), from, to, limit, offset);
}

export function topTracks(db, userId, { from, to }, { limit, offset }, { artistId } = {}) {
  return db.prepare(`SELECT t.id, t.title AS name, a.name AS artist, COUNT(*) AS plays, COUNT(DISTINCT s.user_id) AS listeners
    FROM scrobbles s JOIN tracks t ON t.id = s.track_id JOIN artists a ON a.id = s.artist_id
    WHERE ${userClause(userId)} AND s.ts BETWEEN ? AND ? ${artistId ? 'AND s.artist_id = ?' : ''}
    GROUP BY t.id ORDER BY plays DESC, t.title LIMIT ? OFFSET ?`)
    .all(...userArgs(userId), from, to, ...(artistId ? [artistId] : []), limit, offset);
}

export function topAlbums(db, userId, { from, to }, { limit, offset }, { artistId } = {}) {
  return db.prepare(`SELECT al.id, al.title AS name, a.name AS artist, COUNT(*) AS plays, COUNT(DISTINCT s.user_id) AS listeners
    FROM scrobbles s JOIN albums al ON al.id = s.album_id JOIN artists a ON a.id = al.artist_id
    WHERE ${userClause(userId)} AND s.ts BETWEEN ? AND ? ${artistId ? 'AND s.artist_id = ?' : ''}
    GROUP BY al.id ORDER BY plays DESC, al.title LIMIT ? OFFSET ?`)
    .all(...userArgs(userId), from, to, ...(artistId ? [artistId] : []), limit, offset);
}

export function recentTracks(db, userId, { limit, offset }, { from = 0, to = now() + 300, artistId, trackId, albumId, viewerId } = {}) {
  const where = ['s.user_id = ?', 's.ts BETWEEN ? AND ?'];
  const args = [userId, from, to];
  if (artistId) { where.push('s.artist_id = ?'); args.push(artistId); }
  if (trackId) { where.push('s.track_id = ?'); args.push(trackId); }
  if (albumId) { where.push('s.album_id = ?'); args.push(albumId); }
  const rows = db.prepare(`SELECT s.id, s.ts, s.source, s.ms_played AS msPlayed, t.id AS trackId, t.title AS track,
      a.name AS artist, al.title AS album,
      EXISTS(SELECT 1 FROM loves l WHERE l.user_id = ? AND l.track_id = s.track_id) AS loved
    FROM scrobbles s JOIN tracks t ON t.id = s.track_id JOIN artists a ON a.id = s.artist_id
    LEFT JOIN albums al ON al.id = s.album_id
    WHERE ${where.join(' AND ')} ORDER BY s.ts DESC LIMIT ? OFFSET ?`)
    .all(viewerId ?? -1, ...args, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM scrobbles s WHERE ${where.join(' AND ')}`).get(...args).n;
  return { items: rows.map((r) => ({ ...r, loved: !!r.loved })), total };
}

export function nowPlaying(db, userId) {
  return db.prepare(`SELECT t.title AS track, a.name AS artist, al.title AS album, np.started_at AS startedAt
    FROM now_playing np JOIN tracks t ON t.id = np.track_id JOIN artists a ON a.id = t.artist_id
    LEFT JOIN albums al ON al.id = np.album_id
    WHERE np.user_id = ? AND np.expires_at > ?`).get(userId, now()) || null;
}

export function totals(db, userId, { from, to }) {
  const row = db.prepare(`SELECT COUNT(*) AS scrobbles, COUNT(DISTINCT s.artist_id) AS artists,
      COUNT(DISTINCT s.track_id) AS tracks, COUNT(DISTINCT s.album_id) AS albums,
      SUM(COALESCE(s.ms_played, t.duration_ms, 210000)) AS msListened,
      MIN(s.ts) AS firstTs, MAX(s.ts) AS lastTs
    FROM scrobbles s JOIN tracks t ON t.id = s.track_id
    WHERE ${userClause(userId)} AND s.ts BETWEEN ? AND ?`).get(...userArgs(userId), from, to);
  return { ...row, msListened: row.msListened || 0 };
}

/** Per-day scrobble counts, bucketed in the viewer's timezone (offset in minutes east of UTC). */
export function dailyCounts(db, userId, { from, to }, tzOffsetMin = 0, { artistId, trackId } = {}) {
  const off = Math.round(tzOffsetMin) * 60;
  const extra = [];
  const args = [...userArgs(userId), from, to];
  if (artistId) { extra.push('AND s.artist_id = ?'); args.push(artistId); }
  if (trackId) { extra.push('AND s.track_id = ?'); args.push(trackId); }
  return db.prepare(`SELECT date(s.ts + ${off}, 'unixepoch') AS day, COUNT(*) AS plays
    FROM scrobbles s WHERE ${userClause(userId)} AND s.ts BETWEEN ? AND ? ${extra.join(' ')}
    GROUP BY day ORDER BY day`).all(...args);
}

export function listeningClock(db, userId, { from, to }, tzOffsetMin = 0) {
  const off = Math.round(tzOffsetMin) * 60;
  const hours = Array(24).fill(0);
  const weekdays = Array(7).fill(0); // 0 = Sunday
  for (const r of db.prepare(`SELECT CAST(strftime('%H', s.ts + ${off}, 'unixepoch') AS INTEGER) AS h,
      CAST(strftime('%w', s.ts + ${off}, 'unixepoch') AS INTEGER) AS w, COUNT(*) AS n
    FROM scrobbles s WHERE ${userClause(userId)} AND s.ts BETWEEN ? AND ? GROUP BY h, w`).all(...userArgs(userId), from, to)) {
    hours[r.h] += r.n;
    weekdays[r.w] += r.n;
  }
  return { hours, weekdays };
}

/** Artists that were new to the user in this period (first ever scrobble falls inside it). */
export function newArtists(db, userId, { from, to }, limit = 20) {
  return db.prepare(`SELECT a.id, a.name, f.first_ts AS firstTs,
      (SELECT COUNT(*) FROM scrobbles s2 WHERE s2.user_id = ? AND s2.artist_id = a.id AND s2.ts BETWEEN ? AND ?) AS plays
    FROM (SELECT artist_id, MIN(ts) AS first_ts FROM scrobbles WHERE user_id = ? GROUP BY artist_id) f
    JOIN artists a ON a.id = f.artist_id
    WHERE f.first_ts BETWEEN ? AND ? ORDER BY plays DESC LIMIT ?`)
    .all(userId, from, to, userId, from, to, limit);
}

export function lovedTracks(db, userId, { limit, offset }) {
  const items = db.prepare(`SELECT t.id, t.title AS track, a.name AS artist, l.created_at AS lovedAt
    FROM loves l JOIN tracks t ON t.id = l.track_id JOIN artists a ON a.id = t.artist_id
    WHERE l.user_id = ? ORDER BY l.created_at DESC LIMIT ? OFFSET ?`).all(userId, limit, offset);
  const total = db.prepare('SELECT COUNT(*) AS n FROM loves WHERE user_id = ?').get(userId).n;
  return { items, total };
}

/* ---------- catalog pages ---------- */

export function findArtist(db, name) {
  return db.prepare('SELECT id, name FROM artists WHERE name_lower = ?').get(String(name).trim().toLowerCase()) || null;
}
export function findTrack(db, artistId, title) {
  return db.prepare('SELECT id, title, duration_ms AS durationMs, spotify_uri AS spotifyUri FROM tracks WHERE artist_id = ? AND title_lower = ?')
    .get(artistId, String(title).trim().toLowerCase()) || null;
}
export function findAlbum(db, artistId, title) {
  return db.prepare('SELECT id, title FROM albums WHERE artist_id = ? AND title_lower = ?')
    .get(artistId, String(title).trim().toLowerCase()) || null;
}

/** Instance-wide and per-user numbers for an artist/track/album. `col` is artist_id/track_id/album_id. */
export function entityStats(db, col, id, userId) {
  const g = db.prepare(`SELECT COUNT(*) AS plays, COUNT(DISTINCT user_id) AS listeners, MIN(ts) AS firstTs
    FROM scrobbles WHERE ${col} = ?`).get(id);
  const mine = userId ? db.prepare(`SELECT COUNT(*) AS plays, MIN(ts) AS firstTs, MAX(ts) AS lastTs
    FROM scrobbles WHERE user_id = ? AND ${col} = ?`).get(userId, id) : null;
  return { plays: g.plays, listeners: g.listeners, firstTs: g.firstTs, mine };
}

export function topListeners(db, col, id, limit = 10) {
  return db.prepare(`SELECT u.username, COUNT(*) AS plays FROM scrobbles s JOIN users u ON u.id = s.user_id
    WHERE s.${col} = ? AND u.is_private = 0 GROUP BY u.id ORDER BY plays DESC LIMIT ?`).all(id, limit);
}

/**
 * "Similar artists", learned from listening behaviour on this instance:
 * artists people played within half an hour of playing this one. Works even with
 * a single user, and gets better as more people (and more history) arrive.
 */
export function similarArtists(db, artistId, limit = 12) {
  const rows = db.prepare(`
    WITH anchor AS (SELECT user_id, ts FROM scrobbles WHERE artist_id = ? ORDER BY ts DESC LIMIT 3000)
    SELECT a.id, a.name, COUNT(*) AS together, COUNT(DISTINCT s.user_id) AS users
    FROM anchor x JOIN scrobbles s ON s.user_id = x.user_id AND s.ts BETWEEN x.ts - 1800 AND x.ts + 1800
    JOIN artists a ON a.id = s.artist_id
    WHERE s.artist_id != ?
    GROUP BY a.id`).all(artistId, artistId);
  if (rows.length === 0) return [];
  // Normalise by each artist's overall popularity so ubiquitous artists don't dominate.
  const pop = db.prepare('SELECT COUNT(*) AS n FROM scrobbles WHERE artist_id = ?');
  const scored = rows
    .filter((r) => r.together >= 2)
    .map((r) => ({ ...r, score: (r.together / Math.sqrt(pop.get(r.id).n || 1)) * (1 + Math.log(r.users)) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  const max = scored[0]?.score || 1;
  return scored.map((r) => ({ id: r.id, name: r.name, match: Math.round((r.score / max) * 100) }));
}

/** Taste compatibility between two users, from their overall top-artist play counts. */
export function compatibility(db, userA, userB) {
  const top = (u) => new Map(db.prepare(`SELECT artist_id, COUNT(*) AS n FROM scrobbles WHERE user_id = ?
    GROUP BY artist_id ORDER BY n DESC LIMIT 500`).all(u).map((r) => [r.artist_id, Math.log1p(r.n)]));
  const a = top(userA);
  const b = top(userB);
  let dot = 0, na = 0, nb = 0;
  const shared = [];
  for (const [id, v] of a) {
    na += v * v;
    if (b.has(id)) { dot += v * b.get(id); shared.push([id, v * b.get(id)]); }
  }
  for (const v of b.values()) nb += v * v;
  const score = na && nb ? dot / Math.sqrt(na * nb) : 0;
  shared.sort((x, y) => y[1] - x[1]);
  const names = db.prepare('SELECT name FROM artists WHERE id = ?');
  const label = score > 0.7 ? 'Super' : score > 0.5 ? 'Very high' : score > 0.3 ? 'High' : score > 0.15 ? 'Medium' : score > 0.05 ? 'Low' : 'Very low';
  return { score: Math.round(score * 100), label, sharedArtists: shared.slice(0, 10).map(([id]) => names.get(id).name), sharedCount: shared.length };
}

export function search(db, q, limit = 10) {
  const like = `%${String(q).toLowerCase().replace(/[\\%_]/g, (c) => '\\' + c)}%`;
  const artists = db.prepare(`SELECT a.id, a.name, (SELECT COUNT(*) FROM scrobbles s WHERE s.artist_id = a.id) AS plays
    FROM artists a WHERE a.name_lower LIKE ? ESCAPE '\\' ORDER BY plays DESC LIMIT ?`).all(like, limit);
  const tracks = db.prepare(`SELECT t.id, t.title AS name, a.name AS artist, (SELECT COUNT(*) FROM scrobbles s WHERE s.track_id = t.id) AS plays
    FROM tracks t JOIN artists a ON a.id = t.artist_id WHERE t.title_lower LIKE ? ESCAPE '\\' ORDER BY plays DESC LIMIT ?`).all(like, limit);
  const albums = db.prepare(`SELECT al.id, al.title AS name, a.name AS artist, (SELECT COUNT(*) FROM scrobbles s WHERE s.album_id = al.id) AS plays
    FROM albums al JOIN artists a ON a.id = al.artist_id WHERE al.title_lower LIKE ? ESCAPE '\\' ORDER BY plays DESC LIMIT ?`).all(like, limit);
  const users = db.prepare(`SELECT username FROM users WHERE username_lower LIKE ? ESCAPE '\\' LIMIT ?`).all(like, limit);
  return { artists, tracks, albums, users };
}

export function artistTags(db, artistId, userId) {
  const all = db.prepare(`SELECT tag, COUNT(*) AS n FROM artist_tags WHERE artist_id = ? GROUP BY tag ORDER BY n DESC, tag LIMIT 20`).all(artistId);
  const mine = userId ? db.prepare('SELECT tag FROM artist_tags WHERE artist_id = ? AND user_id = ? ORDER BY tag').all(artistId, userId).map((r) => r.tag) : [];
  return { all, mine };
}

export function tagArtists(db, tag, limit = 50) {
  return db.prepare(`SELECT a.id, a.name, COUNT(DISTINCT at.user_id) AS taggers,
      (SELECT COUNT(*) FROM scrobbles s WHERE s.artist_id = a.id) AS plays
    FROM artist_tags at JOIN artists a ON a.id = at.artist_id WHERE at.tag = ?
    GROUP BY a.id ORDER BY taggers DESC, plays DESC LIMIT ?`).all(tag, limit);
}
