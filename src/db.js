import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  username      TEXT NOT NULL,
  username_lower TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  bio           TEXT NOT NULL DEFAULT '',
  api_token     TEXT NOT NULL UNIQUE,
  is_private    INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Session keys handed out to Last.fm-protocol scrobbler apps.
CREATE TABLE IF NOT EXISTS scrobbler_sessions (
  session_key TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client      TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS artists (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  name_lower TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS albums (
  id          INTEGER PRIMARY KEY,
  artist_id   INTEGER NOT NULL REFERENCES artists(id),
  title       TEXT NOT NULL,
  title_lower TEXT NOT NULL,
  UNIQUE (artist_id, title_lower)
);

CREATE TABLE IF NOT EXISTS tracks (
  id          INTEGER PRIMARY KEY,
  artist_id   INTEGER NOT NULL REFERENCES artists(id),
  title       TEXT NOT NULL,
  title_lower TEXT NOT NULL,
  duration_ms INTEGER,
  spotify_uri TEXT,
  UNIQUE (artist_id, title_lower)
);

CREATE TABLE IF NOT EXISTS scrobbles (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track_id    INTEGER NOT NULL REFERENCES tracks(id),
  artist_id   INTEGER NOT NULL REFERENCES artists(id),
  album_id    INTEGER REFERENCES albums(id),
  ts          INTEGER NOT NULL,          -- unix seconds, when the track started playing
  ms_played   INTEGER,                   -- how long it was actually played, when known
  source      TEXT NOT NULL,             -- manual | lastfm-api | listenbrainz-api | spotify-import | spotify-live | csv-import
  import_id   INTEGER REFERENCES imports(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL,
  UNIQUE (user_id, ts, track_id)
);
CREATE INDEX IF NOT EXISTS scrobbles_user_ts     ON scrobbles(user_id, ts);
CREATE INDEX IF NOT EXISTS scrobbles_user_artist ON scrobbles(user_id, artist_id, ts);
CREATE INDEX IF NOT EXISTS scrobbles_user_track  ON scrobbles(user_id, track_id, ts);
CREATE INDEX IF NOT EXISTS scrobbles_user_album  ON scrobbles(user_id, album_id, ts);
CREATE INDEX IF NOT EXISTS scrobbles_artist_ts   ON scrobbles(artist_id, ts);
CREATE INDEX IF NOT EXISTS scrobbles_track_ts    ON scrobbles(track_id, ts);
CREATE INDEX IF NOT EXISTS scrobbles_album_ts    ON scrobbles(album_id, ts);
CREATE INDEX IF NOT EXISTS scrobbles_ts          ON scrobbles(ts);

CREATE TABLE IF NOT EXISTS now_playing (
  user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  track_id   INTEGER NOT NULL REFERENCES tracks(id),
  album_id   INTEGER REFERENCES albums(id),
  started_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS loves (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track_id   INTEGER NOT NULL REFERENCES tracks(id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, track_id)
);

CREATE TABLE IF NOT EXISTS follows (
  follower_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  followee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (follower_id, followee_id)
);

-- Free-form personal tags on artists, e.g. "shoegaze", "running".
CREATE TABLE IF NOT EXISTS artist_tags (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  artist_id  INTEGER NOT NULL REFERENCES artists(id),
  tag        TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, artist_id, tag)
);
CREATE INDEX IF NOT EXISTS artist_tags_tag ON artist_tags(tag);

CREATE TABLE IF NOT EXISTS imports (
  id              INTEGER PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL,
  filenames       TEXT NOT NULL,
  created_at      INTEGER NOT NULL,
  entries         INTEGER NOT NULL DEFAULT 0,
  imported        INTEGER NOT NULL DEFAULT 0,
  skipped_short   INTEGER NOT NULL DEFAULT 0,
  skipped_podcast INTEGER NOT NULL DEFAULT 0,
  skipped_duplicate INTEGER NOT NULL DEFAULT 0,
  skipped_invalid INTEGER NOT NULL DEFAULT 0,
  first_ts        INTEGER,
  last_ts         INTEGER,
  options         TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS spotify_links (
  user_id        INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  spotify_id     TEXT,
  display_name   TEXT,
  access_token   TEXT NOT NULL,
  refresh_token  TEXT NOT NULL,
  expires_at     INTEGER NOT NULL,
  last_played_ms INTEGER NOT NULL DEFAULT 0,
  last_error     TEXT,
  created_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_states (
  state      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
`;

export function openDatabase(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA);
  return db;
}

/** Run fn inside a transaction; rolls back if it throws. */
export function transaction(db, fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export const now = () => Math.floor(Date.now() / 1000);
