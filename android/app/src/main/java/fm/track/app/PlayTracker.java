package fm.track.app;

/**
 * Decides when a play counts as a scrobble, from a music app's "now playing" metadata and
 * play/pause events. Plain Java (no Android classes) so it can be unit-tested on a JVM.
 *
 * Rules, as on Last.fm: a track counts once it has actually been playing for half its length
 * or 4 minutes, whichever is less; tracks shorter than 30 seconds never count. When the length
 * is unknown, 30 seconds of playback counts. Each play is stamped with the time it started.
 */
public final class PlayTracker {

    public interface Clock {
        long elapsedMs(); // monotonic
        long wallMs();    // System.currentTimeMillis()
    }

    public interface Sink {
        void scrobble(Play play);
        void nowPlaying(Play play, long remainingMs);
        void stopped(Play play);
        void schedule(long delayMs);
        void cancel();
    }

    public static final class Play {
        public final String artist;
        public final String track;
        public String album;
        public long durationMs;
        public long startWallMs;

        Play(String artist, String track, String album, long durationMs) {
            this.artist = artist;
            this.track = track;
            this.album = album;
            this.durationMs = durationMs;
        }
    }

    static final long MIN_TRACK_MS = 30_000;
    static final long MAX_THRESHOLD_MS = 240_000;
    static final long UNKNOWN_LENGTH_THRESHOLD_MS = 30_000;

    private final Clock clock;
    private final Sink sink;

    private Play current;
    private boolean playing;
    private long playedMs;
    private long playingSince = -1;
    private boolean scrobbled;
    private long lastPositionMs = -1;

    public PlayTracker(Clock clock, Sink sink) {
        this.clock = clock;
        this.sink = sink;
    }

    public Play current() { return current; }

    static long threshold(long durationMs) {
        if (durationMs <= 0) return UNKNOWN_LENGTH_THRESHOLD_MS;
        if (durationMs < MIN_TRACK_MS) return Long.MAX_VALUE;
        return Math.min(durationMs / 2, MAX_THRESHOLD_MS);
    }

    long playedMs() {
        return playedMs + (playingSince >= 0 ? clock.elapsedMs() - playingSince : 0);
    }

    /** New "now playing" metadata from the app. */
    public void onMetadata(String artist, String track, String album, long durationMs) {
        if (isBlank(artist) || isBlank(track)) {
            finish();
            current = null;
            return;
        }
        if (current != null && current.artist.equals(artist) && current.track.equals(track)) {
            // Same song; apps often resend metadata (e.g. once artwork loads). Fill in gaps only.
            if (isBlank(current.album) && !isBlank(album)) current.album = album;
            if (current.durationMs <= 0 && durationMs > 0) current.durationMs = durationMs;
            return;
        }
        finish();
        begin(new Play(artist, track, album, durationMs), 0);
    }

    /** Play/pause/seek state from the app. positionMs may be -1 if unknown. */
    public void onState(boolean nowPlaying, long positionMs) {
        if (current == null) {
            playing = nowPlaying;
            lastPositionMs = positionMs;
            return;
        }
        // Same song started over (repeat): count the next play separately.
        if (nowPlaying && playing && scrobbled && positionMs >= 0 && positionMs < 5_000
                && lastPositionMs > positionMs + 10_000) {
            Play again = new Play(current.artist, current.track, current.album, current.durationMs);
            finish();
            playing = true;
            begin(again, positionMs);
            lastPositionMs = positionMs;
            return;
        }
        if (nowPlaying && !playing) {
            playing = true;
            playingSince = clock.elapsedMs();
            if (current.startWallMs == 0) current.startWallMs = clock.wallMs() - Math.max(0, positionMs);
            announce();
        } else if (!nowPlaying && playing) {
            playing = false;
            playedMs = playedMs();
            playingSince = -1;
            sink.cancel();
            sink.stopped(current);
        }
        if (positionMs >= 0) lastPositionMs = positionMs;
    }

    /** Called when a scheduled check comes due. */
    public void tick() {
        if (current == null || scrobbled) return;
        if (playedMs() >= threshold(current.durationMs)) {
            scrobbled = true;
            sink.scrobble(current);
        } else if (playing) {
            sink.schedule(threshold(current.durationMs) - playedMs());
        }
    }

    /** The app's session went away. */
    public void stop() {
        finish();
        current = null;
        playing = false;
    }

    private void begin(Play play, long positionMs) {
        current = play;
        playedMs = 0;
        scrobbled = false;
        playingSince = playing ? clock.elapsedMs() : -1;
        lastPositionMs = positionMs;
        if (playing) {
            current.startWallMs = clock.wallMs() - Math.max(0, positionMs);
            announce();
        }
    }

    private void announce() {
        long threshold = threshold(current.durationMs);
        long remaining = current.durationMs > 0 ? Math.max(0, current.durationMs - Math.max(0, lastPositionMs)) : -1;
        sink.nowPlaying(current, remaining);
        if (!scrobbled && threshold != Long.MAX_VALUE) sink.schedule(Math.max(0, threshold - playedMs()));
    }

    /** Close out the current play, scrobbling it if it qualified but the timer hadn't fired yet. */
    private void finish() {
        if (current == null) return;
        if (!scrobbled && playedMs() >= threshold(current.durationMs)) {
            scrobbled = true;
            sink.scrobble(current);
        }
        if (playing) {
            playedMs = playedMs();
            playingSince = clock.elapsedMs();
        }
        sink.cancel();
        sink.stopped(current);
    }

    private static boolean isBlank(String s) {
        return s == null || s.trim().isEmpty();
    }
}
