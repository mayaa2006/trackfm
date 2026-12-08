package fm.track.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Before;
import org.junit.Test;

import java.util.ArrayList;
import java.util.List;

public class PlayTrackerTest {
    long now = 0;          // elapsed ms
    final long wall0 = 1_700_000_000_000L;
    final List<PlayTracker.Play> scrobbles = new ArrayList<>();
    final List<String> nowPlaying = new ArrayList<>();
    long scheduledAt = -1; // absolute elapsed time of the pending tick, -1 if none
    PlayTracker t;

    @Before
    public void setUp() {
        t = new PlayTracker(new PlayTracker.Clock() {
            public long elapsedMs() { return now; }
            public long wallMs() { return wall0 + now; }
        }, new PlayTracker.Sink() {
            public void scrobble(PlayTracker.Play p) { scrobbles.add(p); }
            public void nowPlaying(PlayTracker.Play p, long remaining) { nowPlaying.add(p.track); }
            public void stopped(PlayTracker.Play p) { }
            public void schedule(long delay) { scheduledAt = now + delay; }
            public void cancel() { scheduledAt = -1; }
        });
    }

    /** Advance time, firing scheduled ticks the way the Handler would. */
    void advance(long ms) {
        long end = now + ms;
        while (scheduledAt >= 0 && scheduledAt <= end) {
            now = scheduledAt;
            scheduledAt = -1;
            t.tick();
        }
        now = end;
    }

    @Test
    public void thresholds() {
        assertEquals(30_000, PlayTracker.threshold(0));
        assertEquals(Long.MAX_VALUE, PlayTracker.threshold(29_000));
        assertEquals(90_000, PlayTracker.threshold(180_000));
        assertEquals(240_000, PlayTracker.threshold(600_000));
    }

    @Test
    public void scrobblesAtHalfway() {
        t.onMetadata("Artist", "Song", "Album", 200_000);
        t.onState(true, 0);
        assertEquals(List.of("Song"), nowPlaying);
        advance(99_000);
        assertEquals(0, scrobbles.size());
        advance(2_000);
        assertEquals(1, scrobbles.size());
        assertEquals(wall0, scrobbles.get(0).startWallMs);
        advance(200_000);
        assertEquals(1, scrobbles.size());
    }

    @Test
    public void pausesDontCount() {
        t.onMetadata("A", "S", null, 200_000);
        t.onState(true, 0);
        advance(60_000);
        t.onState(false, 60_000);
        advance(600_000);
        assertEquals(0, scrobbles.size());
        t.onState(true, 60_000);
        advance(39_000);
        assertEquals(0, scrobbles.size());
        advance(2_000);
        assertEquals(1, scrobbles.size());
    }

    @Test
    public void skippedSongsDontCount() {
        t.onState(true, 0);
        t.onMetadata("A", "One", null, 200_000);
        advance(20_000);
        t.onMetadata("A", "Two", null, 200_000);
        advance(150_000);
        t.onMetadata("A", "Three", null, 200_000);
        assertEquals(1, scrobbles.size());
        assertEquals("Two", scrobbles.get(0).track);
        assertEquals(wall0 + 20_000, scrobbles.get(0).startWallMs);
    }

    @Test
    public void shortTracksNeverCount() {
        t.onState(true, 0);
        t.onMetadata("A", "Jingle", null, 20_000);
        advance(20_000);
        t.onMetadata("A", "Next", null, 0);
        assertEquals(0, scrobbles.size());
        advance(31_000); // unknown length: counts after 30 s
        assertEquals(1, scrobbles.size());
    }

    @Test
    public void repeatedMetadataIsTheSamePlay() {
        t.onState(true, 0);
        t.onMetadata("A", "S", null, 0);
        advance(10_000);
        t.onMetadata("A", "S", "Album", 200_000);
        assertEquals("Album", t.current().album);
        advance(91_000);
        assertEquals(1, scrobbles.size());
    }

    @Test
    public void repeatOneCountsAgain() {
        t.onMetadata("A", "Loop", null, 100_000);
        t.onState(true, 0);
        advance(98_000);
        t.onState(true, 98_000);
        assertEquals(1, scrobbles.size());
        advance(2_000);
        t.onState(true, 0); // looped back to the start
        advance(51_000);
        assertEquals(2, scrobbles.size());
        assertTrue(scrobbles.get(1).startWallMs > scrobbles.get(0).startWallMs);
    }

    @Test
    public void stopFlushesQualifiedPlay() {
        t.onMetadata("A", "S", null, 200_000);
        t.onState(true, 0);
        now += 120_000; // timer didn't get a chance to fire
        t.stop();
        assertEquals(1, scrobbles.size());
    }
}
