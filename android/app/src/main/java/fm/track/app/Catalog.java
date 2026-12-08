package fm.track.app;

import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;

import java.security.SecureRandom;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Writes plays recorded on the phone. Mirrors src/scrobbles.js (same name clean-up, same
 * case-insensitive matching, same tables) so phone scrobbles merge with imported history.
 */
public final class Catalog {
    private static final Pattern SPACES = Pattern.compile("\\s+", Pattern.UNICODE_CHARACTER_CLASS);

    private Catalog() {}

    static String clean(String s) {
        if (s == null) return "";
        String out = SPACES.matcher(s).replaceAll(" ").trim();
        return out.length() > 500 ? out.substring(0, 500) : out;
    }

    static String lower(String s) {
        return s.toLowerCase(Locale.ROOT);
    }

    /** The phone's one user; created on first use if the app hasn't been opened yet. */
    static long userId(SQLiteDatabase db) {
        try (Cursor c = db.rawQuery("SELECT id FROM users ORDER BY id LIMIT 1", null)) {
            if (c.moveToFirst()) return c.getLong(0);
        }
        byte[] b = new byte[24];
        new SecureRandom().nextBytes(b);
        StringBuilder token = new StringBuilder();
        for (byte x : b) token.append(String.format("%02x", x));
        db.execSQL("INSERT INTO users (username, username_lower, password_hash, api_token, created_at) VALUES ('me', 'me', '', ?, ?)",
                new Object[]{token.toString(), now()});
        try (Cursor c = db.rawQuery("SELECT id FROM users ORDER BY id LIMIT 1", null)) {
            c.moveToFirst();
            return c.getLong(0);
        }
    }

    static long now() {
        return System.currentTimeMillis() / 1000;
    }

    private static Long findId(SQLiteDatabase db, String sql, String... args) {
        try (Cursor c = db.rawQuery(sql, args)) {
            return c.moveToFirst() ? c.getLong(0) : null;
        }
    }

    static long artist(SQLiteDatabase db, String name) {
        Long id = findId(db, "SELECT id FROM artists WHERE name_lower = ?", lower(name));
        if (id != null) return id;
        return insert(db, "INSERT INTO artists (name, name_lower) VALUES (?, ?)", name, lower(name));
    }

    private static long insert(SQLiteDatabase db, String sql, Object... args) {
        android.database.sqlite.SQLiteStatement st = db.compileStatement(sql);
        try {
            for (int i = 0; i < args.length; i++) {
                Object v = args[i];
                if (v == null) st.bindNull(i + 1);
                else if (v instanceof Long || v instanceof Integer) st.bindLong(i + 1, ((Number) v).longValue());
                else st.bindString(i + 1, v.toString());
            }
            return st.executeInsert();
        } finally {
            st.close();
        }
    }

    static Long album(SQLiteDatabase db, long artistId, String title) {
        if (title == null || title.isEmpty()) return null;
        Long id = findId(db, "SELECT id FROM albums WHERE artist_id = ? AND title_lower = ?", String.valueOf(artistId), lower(title));
        if (id != null) return id;
        return insert(db, "INSERT INTO albums (artist_id, title, title_lower) VALUES (?, ?, ?)", artistId, title, lower(title));
    }

    static long track(SQLiteDatabase db, long artistId, String title, long durationMs) {
        Long id = findId(db, "SELECT id FROM tracks WHERE artist_id = ? AND title_lower = ?", String.valueOf(artistId), lower(title));
        if (id != null) {
            if (durationMs > 0) db.execSQL("UPDATE tracks SET duration_ms = COALESCE(duration_ms, ?) WHERE id = ?", new Object[]{durationMs, id});
            return id;
        }
        return insert(db, "INSERT INTO tracks (artist_id, title, title_lower, duration_ms) VALUES (?, ?, ?, ?)",
                artistId, title, lower(title), durationMs > 0 ? durationMs : null);
    }

    /** Record a play. Returns true if it was new. */
    public static boolean scrobble(SQLiteDatabase db, PlayTracker.Play p, String source) {
        String artist = clean(p.artist), title = clean(p.track), albumTitle = clean(p.album);
        if (artist.isEmpty() || title.isEmpty()) return false;
        db.beginTransaction();
        try {
            long user = userId(db);
            long artistId = artist(db, artist);
            long trackId = track(db, artistId, title, p.durationMs);
            Long albumId = album(db, artistId, albumTitle);
            long ts = p.startWallMs / 1000;
            long rowid = insert(db, "INSERT OR IGNORE INTO scrobbles (user_id, track_id, artist_id, album_id, ts, ms_played, source, created_at) " +
                    "VALUES (?, ?, ?, ?, ?, NULL, ?, ?)", user, trackId, artistId, albumId, ts, source, now());
            db.execSQL("DELETE FROM now_playing WHERE user_id = ? AND track_id = ?", new Object[]{user, trackId});
            db.setTransactionSuccessful();
            return rowid != -1;
        } finally {
            db.endTransaction();
        }
    }

    public static void nowPlaying(SQLiteDatabase db, PlayTracker.Play p, long remainingMs) {
        String artist = clean(p.artist), title = clean(p.track);
        if (artist.isEmpty() || title.isEmpty()) return;
        db.beginTransaction();
        try {
            long user = userId(db);
            long artistId = artist(db, artist);
            long trackId = track(db, artistId, title, p.durationMs);
            Long albumId = album(db, artistId, clean(p.album));
            long start = now();
            long ttl = remainingMs > 0 ? remainingMs / 1000 + 30 : 600;
            db.execSQL("INSERT OR REPLACE INTO now_playing (user_id, track_id, album_id, started_at, expires_at) VALUES (?, ?, ?, ?, ?)",
                    new Object[]{user, trackId, albumId, start, start + ttl});
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    public static void clearNowPlaying(SQLiteDatabase db) {
        db.execSQL("DELETE FROM now_playing");
    }
}
