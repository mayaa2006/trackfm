// Core catalog + scrobble writing. Every source (manual, scrobbler APIs,
// Spotify import, Spotify live sync) goes through insertScrobble().
import { now } from './db.js';

const MIN_TS = Date.UTC(2000, 0, 1) / 1000;

export function cleanName(value) {
  if (value == null) return '';
  return String(value).replace(/\s+/g, ' ').trim().slice(0, 500);
}

const stmtCache = new WeakMap();
function stmts(db) {
  let s = stmtCache.get(db);
  if (s) return s;
  s = {
    findArtist: db.prepare('SELECT id FROM artists WHERE name_lower = ?'),
    addArtist: db.prepare('INSERT INTO artists (name, name_lower) VALUES (?, ?)'),
    findAlbum: db.prepare('SELECT id FROM albums WHERE artist_id = ? AND title_lower = ?'),
    addAlbum: db.prepare('INSERT INTO albums (artist_id, title, title_lower) VALUES (?, ?, ?)'),
    findTrack: db.prepare('SELECT id, duration_ms, spotify_uri FROM tracks WHERE artist_id = ? AND title_lower = ?'),
    addTrack: db.prepare('INSERT INTO tracks (artist_id, title, title_lower, duration_ms, spotify_uri) VALUES (?, ?, ?, ?, ?)'),
    updTrack: db.prepare('UPDATE tracks SET duration_ms = COALESCE(duration_ms, ?), spotify_uri = COALESCE(spotify_uri, ?) WHERE id = ?'),
    nearby: db.prepare('SELECT 1 FROM scrobbles WHERE user_id = ? AND track_id = ? AND ts BETWEEN ? AND ? LIMIT 1'),
    insert: db.prepare(`INSERT OR IGNORE INTO scrobbles
      (user_id, track_id, artist_id, album_id, ts, ms_played, source, import_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    setNowPlaying: db.prepare(`INSERT INTO now_playing (user_id, track_id, album_id, started_at, expires_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET track_id = excluded.track_id, album_id = excluded.album_id,
        started_at = excluded.started_at, expires_at = excluded.expires_at`),
    clearNowPlayingFor: db.prepare('DELETE FROM now_playing WHERE user_id = ? AND track_id = ?'),
  };
  stmtCache.set(db, s);
  return s;
}

export function getOrCreateArtist(db, name) {
  const s = stmts(db);
  const clean = cleanName(name);
  const lower = clean.toLowerCase();
  const row = s.findArtist.get(lower);
  if (row) return row.id;
  return Number(s.addArtist.run(clean, lower).lastInsertRowid);
}

export function getOrCreateAlbum(db, artistId, title) {
  const clean = cleanName(title);
  if (!clean) return null;
  const s = stmts(db);
  const lower = clean.toLowerCase();
  const row = s.findAlbum.get(artistId, lower);
  if (row) return row.id;
  return Number(s.addAlbum.run(artistId, clean, lower).lastInsertRowid);
}

export function getOrCreateTrack(db, artistId, title, { durationMs = null, spotifyUri = null } = {}) {
  const s = stmts(db);
  const clean = cleanName(title);
  const lower = clean.toLowerCase();
  const row = s.findTrack.get(artistId, lower);
  if (row) {
    if ((durationMs && !row.duration_ms) || (spotifyUri && !row.spotify_uri)) {
      s.updTrack.run(durationMs || null, spotifyUri || null, row.id);
    }
    return row.id;
  }
  return Number(s.addTrack.run(artistId, clean, lower, durationMs || null, spotifyUri || null).lastInsertRowid);
}

/** Resolve artist/track/album names to catalog ids, creating rows as needed. */
export function resolveTrack(db, { artist, track, album, durationMs, spotifyUri }) {
  const artistId = getOrCreateArtist(db, artist);
  const trackId = getOrCreateTrack(db, artistId, track, { durationMs, spotifyUri });
  const albumId = album ? getOrCreateAlbum(db, artistId, album) : null;
  return { artistId, trackId, albumId };
}

/**
 * Record one play. Returns 'inserted', 'duplicate' or 'invalid'.
 *
 * dedupeWindow (seconds): also treat a play of the same track within this many
 * seconds of an existing scrobble as a duplicate. Imports use this so the same
 * listen recorded by a live scrobbler and by the Spotify export isn't counted twice.
 */
export function insertScrobble(db, userId, play, { dedupeWindow = 0 } = {}) {
  const artist = cleanName(play.artist);
  const track = cleanName(play.track);
  const ts = Math.floor(Number(play.ts));
  if (!artist || !track || !Number.isFinite(ts)) return 'invalid';
  if (ts < MIN_TS || ts > now() + 300) return 'invalid';

  const s = stmts(db);
  const { artistId, trackId, albumId } = resolveTrack(db, { ...play, artist, track });
  if (dedupeWindow > 0 && s.nearby.get(userId, trackId, ts - dedupeWindow, ts + dedupeWindow)) {
    return 'duplicate';
  }
  const res = s.insert.run(
    userId, trackId, artistId, albumId, ts,
    play.msPlayed != null ? Math.round(play.msPlayed) : null,
    play.source || 'manual', play.importId ?? null, now(),
  );
  if (res.changes === 0) return 'duplicate';
  if (play.source !== 'spotify-import') s.clearNowPlayingFor.run(userId, trackId);
  return 'inserted';
}

export function setNowPlaying(db, userId, { artist, track, album, durationMs }) {
  artist = cleanName(artist);
  track = cleanName(track);
  if (!artist || !track) return false;
  const { trackId, albumId } = resolveTrack(db, { artist, track, album, durationMs });
  const started = now();
  const ttl = durationMs ? Math.ceil(durationMs / 1000) + 30 : 600;
  stmts(db).setNowPlaying.run(userId, trackId, albumId, started, started + ttl);
  return true;
}

/** Last.fm's rule: a track counts once it's been played for half its length or 4 minutes, and is over 30s long. */
export function passesScrobbleRule(msPlayed, durationMs, minMs = 30000) {
  if (msPlayed == null) return true;
  if (msPlayed < minMs) return false;
  if (durationMs && durationMs > 0) return msPlayed >= Math.min(durationMs / 2, 240000);
  return true;
}
