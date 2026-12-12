package fm.track.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class ArtworkTest {
    @Test
    public void oldLargeUrlsAskForSmallerFiles() {
        assertEquals("https://cdn-images.dzcdn.net/images/artist/0d58/500x500-000000-80-0-0.jpg",
                Artwork.smaller("https://cdn-images.dzcdn.net/images/artist/0d58/1000x1000-000000-80-0-0.jpg"));
        assertEquals("https://is1-ssl.mzstatic.com/image/thumb/x/dj.jpg/600x600bb.jpg",
                Artwork.smaller("https://is1-ssl.mzstatic.com/image/thumb/x/dj.jpg/1000x1000bb.jpg"));
        String already = "https://cdn-images.dzcdn.net/images/cover/ab/500x500-000000-80-0-0.jpg";
        assertEquals(already, Artwork.smaller(already));
    }

    @Test
    public void sizesCoverTheScreen() {
        // Page headers are at most 160 CSS px; at 3× that's 480 px.
        assertTrue(Artwork.LARGE_PX >= 480);
        assertEquals(30L * 24 * 3600 * 1000, Artwork.KEEP_MS);
    }
}
