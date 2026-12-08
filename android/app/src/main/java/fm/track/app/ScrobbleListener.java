package fm.track.app;

import android.content.ComponentName;
import android.content.Context;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.media.MediaMetadata;
import android.media.session.MediaController;
import android.media.session.MediaSession;
import android.media.session.MediaSessionManager;
import android.media.session.PlaybackState;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.SystemClock;
import android.provider.Settings;
import android.service.notification.NotificationListenerService;
import android.util.Log;

import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Scrobbles what other apps play. Android lets an app with notification access read the
 * "now playing" info that music apps publish (the same info the lock screen shows); this
 * service watches those media sessions and records plays into TrackFM's database.
 * The system keeps it running in the background as long as access is granted.
 */
public class ScrobbleListener extends NotificationListenerService implements MediaSessionManager.OnActiveSessionsChangedListener {
    private static final String TAG = "TrackFM";

    /** Music apps that are scrobbled by default. Others are recorded but off until switched on in Settings. */
    static final Set<String> MUSIC_APPS = new HashSet<>(Arrays.asList(
            "com.spotify.music", "com.spotify.lite",
            "com.google.android.apps.youtube.music", "app.revanced.android.apps.youtube.music", "app.rvx.android.apps.youtube.music",
            "com.apple.android.music", "deezer.android.app", "com.aspiro.tidal", "com.soundcloud.android",
            "com.amazon.mp3", "com.pandora.android", "com.qobuz.music", "com.bandcamp.android",
            "com.maxmpz.audioplayer", "com.sec.android.app.music", "com.google.android.music",
            "in.krosbits.musicolet", "code.name.monkey.retromusic", "com.kodarkooperativet.blackplayerex",
            "com.neutroncode.mp", "org.akanework.gramophone", "com.simplemobiletools.musicplayer",
            "org.fossify.musicplayer", "com.shabinder.spotiflyer", "com.anghami", "com.jio.media.jiobeats",
            "com.gaana", "com.audiomack", "com.napster.android", "com.mmm.trebelmusic", "fm.last.android",
            "com.miui.player", "com.oppo.music", "com.heytap.music", "com.huawei.music", "com.sonyericsson.music",
            "com.foobar2000.foobar2000", "com.doubleTwist.cloudPlayer", "org.lineageos.eleven", "com.musicolet"
    ));

    private HandlerThread thread;
    private Handler handler;
    private MediaSessionManager sessions;
    private final Map<MediaSession.Token, Watched> watched = new HashMap<>();

    public static boolean hasAccess(Context context) {
        String flat = Settings.Secure.getString(context.getContentResolver(), "enabled_notification_listeners");
        if (flat == null) return false;
        String me = new ComponentName(context, ScrobbleListener.class).flattenToString();
        for (String s : flat.split(":")) if (s.equals(me)) return true;
        return false;
    }

    @Override
    public void onListenerConnected() {
        thread = new HandlerThread("TrackFM-scrobbler");
        thread.start();
        handler = new Handler(thread.getLooper());
        sessions = (MediaSessionManager) getSystemService(Context.MEDIA_SESSION_SERVICE);
        ComponentName me = new ComponentName(this, ScrobbleListener.class);
        handler.post(() -> {
            try {
                sessions.addOnActiveSessionsChangedListener(this, me, handler);
                onActiveSessionsChanged(sessions.getActiveSessions(me));
            } catch (SecurityException e) {
                Log.w(TAG, "No access to media sessions", e);
            }
        });
    }

    @Override
    public void onListenerDisconnected() {
        if (handler == null) return;
        handler.post(() -> {
            try { sessions.removeOnActiveSessionsChangedListener(this); } catch (Exception ignored) {}
            for (Watched w : watched.values()) w.close();
            watched.clear();
            thread.quitSafely();
        });
    }

    @Override
    public void onActiveSessionsChanged(List<MediaController> controllers) {
        Set<MediaSession.Token> live = new HashSet<>();
        if (controllers != null) {
            for (MediaController c : controllers) {
                live.add(c.getSessionToken());
                if (!watched.containsKey(c.getSessionToken())) watched.put(c.getSessionToken(), new Watched(c));
            }
        }
        for (MediaSession.Token t : new HashSet<>(watched.keySet())) {
            if (!live.contains(t)) watched.remove(t).close();
        }
    }

    /* ---------------- per-app session ---------------- */

    private final class Watched extends MediaController.Callback {
        final MediaController controller;
        final String pkg;
        final String label;
        final PlayTracker tracker;
        final Runnable tick;

        Watched(MediaController c) {
            controller = c;
            pkg = c.getPackageName();
            label = appLabel(ScrobbleListener.this, pkg);
            SQLiteDatabase db = Db.get(ScrobbleListener.this).sql;
            rememberApp(db, pkg, label);
            tick = () -> { if (enabled()) tracker().tick(); };
            tracker = new PlayTracker(new PlayTracker.Clock() {
                public long elapsedMs() { return SystemClock.elapsedRealtime(); }
                public long wallMs() { return System.currentTimeMillis(); }
            }, new PlayTracker.Sink() {
                public void scrobble(PlayTracker.Play p) {
                    if (!enabled()) return;
                    try {
                        boolean added = Catalog.scrobble(db, p, "phone:" + label);
                        Log.i(TAG, (added ? "Scrobbled " : "Already had ") + p.artist + " – " + p.track + " from " + label);
                    } catch (Exception e) { Log.e(TAG, "Couldn't save scrobble", e); }
                }
                public void nowPlaying(PlayTracker.Play p, long remainingMs) {
                    if (!enabled()) return;
                    try { Catalog.nowPlaying(db, p, remainingMs); } catch (Exception e) { Log.e(TAG, "now playing", e); }
                }
                public void stopped(PlayTracker.Play p) {
                    if (!enabled()) return;
                    try { Catalog.clearNowPlaying(db); } catch (Exception ignored) {}
                }
                public void schedule(long delayMs) { handler.removeCallbacks(tick); handler.postDelayed(tick, delayMs + 500); }
                public void cancel() { handler.removeCallbacks(tick); }
            });
            c.registerCallback(this, handler);
            onMetadataChanged(c.getMetadata());
            onPlaybackStateChanged(c.getPlaybackState());
        }

        PlayTracker tracker() { return tracker; }

        boolean enabled() {
            try (Cursor cur = Db.get(ScrobbleListener.this).sql.rawQuery("SELECT enabled FROM media_apps WHERE package = ?", new String[]{pkg})) {
                return cur.moveToFirst() && cur.getInt(0) == 1;
            }
        }

        @Override
        public void onMetadataChanged(MediaMetadata m) {
            if (m == null) { tracker.onMetadata(null, null, null, 0); return; }
            String artist = m.getString(MediaMetadata.METADATA_KEY_ARTIST);
            if (artist == null || artist.trim().isEmpty()) artist = m.getString(MediaMetadata.METADATA_KEY_ALBUM_ARTIST);
            tracker.onMetadata(artist, m.getString(MediaMetadata.METADATA_KEY_TITLE),
                    m.getString(MediaMetadata.METADATA_KEY_ALBUM), m.getLong(MediaMetadata.METADATA_KEY_DURATION));
        }

        @Override
        public void onPlaybackStateChanged(PlaybackState s) {
            if (s == null) return;
            boolean playing = s.getState() == PlaybackState.STATE_PLAYING;
            long pos = s.getPosition();
            if (playing && s.getLastPositionUpdateTime() > 0) {
                pos += (long) ((SystemClock.elapsedRealtime() - s.getLastPositionUpdateTime()) * s.getPlaybackSpeed());
            }
            tracker.onState(playing, pos);
        }

        @Override
        public void onSessionDestroyed() {
            tracker.stop();
        }

        void close() {
            try { controller.unregisterCallback(this); } catch (Exception ignored) {}
            handler.removeCallbacks(tick);
            tracker.stop();
        }
    }

    /* ---------------- helpers shared with the settings screen ---------------- */

    static String appLabel(Context context, String pkg) {
        PackageManager pm = context.getPackageManager();
        try {
            return pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString();
        } catch (PackageManager.NameNotFoundException e) {
            return pkg;
        }
    }

    static void rememberApp(SQLiteDatabase db, String pkg, String label) {
        db.execSQL("INSERT OR IGNORE INTO media_apps (package, label, enabled, last_seen) VALUES (?, ?, ?, ?)",
                new Object[]{pkg, label, MUSIC_APPS.contains(pkg) ? 1 : 0, Catalog.now()});
        db.execSQL("UPDATE media_apps SET label = ?, last_seen = ? WHERE package = ?", new Object[]{label, Catalog.now(), pkg});
    }
}
