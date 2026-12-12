package fm.track.app;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Build;
import android.util.Log;
import android.webkit.WebResourceResponse;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.text.Normalizer;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Semaphore;

/**
 * Serves /api/art/{artist|album|track}?artist=…&name=…[&size=large] to the web UI:
 * looks the picture up on Deezer, then iTunes (no API keys needed), remembers the result in
 * the same `artwork` table the server uses, and caches the image file on the phone.
 * A port of src/artwork.js's matching rules.
 *
 * Cached images are shrunk to what the screen needs (250 px for thumbnails, 500 px for page
 * headers), re-encoded as WebP and deleted after 30 days.
 */
final class Artwork {
    private static final long FOUND_TTL = 90L * 86400, MISS_TTL = 7L * 86400;
    private static final String UA = "TrackFM-Android/" + BuildInfo.VERSION;

    /** Thumbnails show at up to ~90 CSS px, page headers at up to 160; ×3 for sharp screens. */
    static final int SMALL_PX = 250, LARGE_PX = 500;
    /** WebP quality. 90 looks the same as the source and is ~25% smaller than it; lossless is ~3× bigger. */
    static final int WEBP_QUALITY = 90;
    static final long KEEP_MS = 30L * 86_400_000;
    private static final long SWEEP_EVERY_MS = 6L * 3_600_000;
    private volatile long lastSweep;

    private final Context context;
    private final File cacheDir;
    private final Semaphore network = new Semaphore(4);
    private final Map<String, Object> locks = new ConcurrentHashMap<>();

    Artwork(Context context) {
        this.context = context.getApplicationContext();
        this.cacheDir = new File(context.getCacheDir(), "art");
        //noinspection ResultOfMethodCallIgnored
        cacheDir.mkdirs();
        sweepSoon();
    }

    /** Deletes cached images older than 30 days, and files left by older versions (unshrunk JPEGs). */
    private void sweepSoon() {
        long now = System.currentTimeMillis();
        if (now - lastSweep < SWEEP_EVERY_MS) return;
        lastSweep = now;
        new Thread(() -> {
            File[] files = cacheDir.listFiles();
            if (files == null) return;
            int gone = 0;
            for (File f : files) {
                if (!f.getName().endsWith(".webp") || now - f.lastModified() > KEEP_MS) {
                    if (f.delete()) gone++;
                }
            }
            if (gone > 0) Log.i("TrackFM", "artwork cache: deleted " + gone + " old images");
        }, "art-sweep").start();
    }

    /* ---------------- matching, as in src/artwork.js ---------------- */

    static String normName(String s) {
        if (s == null) return "";
        String x = Normalizer.normalize(s, Normalizer.Form.NFKD).replaceAll("[\\u0300-\\u036f]", "").toLowerCase(Locale.ROOT);
        x = x.replaceAll("\\s*[(\\[][^)\\]]*(remaster|deluxe|edition|version|expanded|anniversary|bonus|mono|stereo|live|explicit)[^)\\]]*[)\\]]", "");
        x = x.replaceAll("\\s+-\\s+.*(remaster|deluxe|edition|version).*$", "");
        x = x.replace("&", "and");
        x = x.replaceAll("^the\\s+", "");
        return x.replaceAll("[^\\p{L}\\p{N}]+", "");
    }

    static boolean same(String a, String b) {
        String x = normName(a), y = normName(b);
        return !x.isEmpty() && !y.isEmpty() && (x.equals(y) || (x.length() > 3 && y.length() > 3 && (x.contains(y) || y.contains(x))));
    }

    /* ---------------- request handling ---------------- */

    WebResourceResponse serve(Uri uri) {
        String kind = uri.getLastPathSegment();
        String artist = uri.getQueryParameter("artist");
        String name = uri.getQueryParameter("name");
        boolean large = "large".equals(uri.getQueryParameter("size"));
        try {
            String[] found = resolve(kind, artist, name);
            if ("track".equals(kind) && found == null) {
                // Fall back to the cover of the album this track is usually scrobbled from.
                String album = mostPlayedAlbum(artist, name);
                if (album != null) found = resolve("album", artist, album);
            }
            if (found == null) return notFound();
            sweepSoon();
            String url = large && found[1] != null ? smaller(found[1]) : found[0];
            Image img = image(url, large ? LARGE_PX : SMALL_PX);
            if (img == null) return notFound();
            WebResourceResponse r = new WebResourceResponse(img.mime, null, new ByteArrayInputStream(img.bytes));
            Map<String, String> h = new HashMap<>();
            h.put("Cache-Control", "max-age=86400");
            r.setResponseHeaders(h);
            return r;
        } catch (Exception e) {
            return notFound();
        }
    }

    private static WebResourceResponse notFound() {
        WebResourceResponse r = new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
        r.setStatusCodeAndReasonPhrase(404, "Not Found");
        return r;
    }

    private String mostPlayedAlbum(String artist, String track) {
        SQLiteDatabase db = Db.get(context).sql;
        try (Cursor c = db.rawQuery("SELECT al.title FROM scrobbles s JOIN albums al ON al.id = s.album_id " +
                "JOIN tracks t ON t.id = s.track_id JOIN artists a ON a.id = t.artist_id " +
                "WHERE a.name_lower = ? AND t.title_lower = ? GROUP BY al.id ORDER BY COUNT(*) DESC LIMIT 1",
                new String[]{Catalog.lower(Catalog.clean(artist)), Catalog.lower(Catalog.clean(track))})) {
            return c.moveToFirst() ? c.getString(0) : null;
        }
    }

    /** {small, large} image URLs, or null. Cached in the artwork table, misses included. */
    String[] resolve(String kind, String artist, String name) throws Exception {
        if (artist == null || artist.isEmpty()) return null;
        if (!"artist".equals(kind) && (name == null || name.isEmpty())) return null;
        if (!"artist".equals(kind) && !"album".equals(kind) && !"track".equals(kind)) return null;
        String key = "artist".equals(kind) ? orLower(normName(artist), artist) : orLower(normName(artist), artist) + "\u0000" + orLower(normName(name), name);
        SQLiteDatabase db = Db.get(context).sql;
        Object lock = locks.computeIfAbsent(kind + ":" + key, k -> new Object());
        synchronized (lock) {
            try (Cursor c = db.rawQuery("SELECT small, large, fetched_at FROM artwork WHERE kind = ? AND key = ?", new String[]{kind, key})) {
                if (c.moveToFirst()) {
                    String small = c.getString(0);
                    long age = Catalog.now() - c.getLong(2);
                    if (age < (small != null ? FOUND_TTL : MISS_TTL)) return small != null ? new String[]{small, c.getString(1)} : null;
                }
            }
            String[] found = lookup(kind, artist, name);
            db.execSQL("INSERT OR REPLACE INTO artwork (kind, key, small, large, source, fetched_at) VALUES (?, ?, ?, ?, ?, ?)",
                    new Object[]{kind, key, found == null ? null : found[0], found == null ? null : found[1], found == null ? null : found[2], Catalog.now()});
            return found;
        }
    }

    private static String orLower(String norm, String raw) {
        return norm.isEmpty() ? raw.toLowerCase(Locale.ROOT) : norm;
    }

    private String[] lookup(String kind, String artist, String name) {
        network.acquireUninterruptibly();
        try {
            String[] r = null;
            try { r = deezer(kind, artist, name); } catch (Exception ignored) {}
            if (r == null && !"artist".equals(kind)) {
                try { r = itunes(kind, artist, name); } catch (Exception ignored) {}
            }
            return r;
        } finally {
            network.release();
        }
    }

    private static boolean realDeezerPic(String url) {
        return url != null && !url.matches(".*/images/(artist|cover)//.*");
    }

    private String[] deezer(String kind, String artist, String name) throws Exception {
        String q;
        switch (kind) {
            case "artist": q = artist; break;
            case "album": q = "artist:\"" + artist + "\" album:\"" + name + "\""; break;
            default: q = "artist:\"" + artist + "\" track:\"" + name + "\"";
        }
        JSONArray data = new JSONObject(get("https://api.deezer.com/search/" + kind + "?limit=10&q=" + enc(q))).optJSONArray("data");
        if (data == null) return null;
        for (int i = 0; i < data.length(); i++) {
            JSONObject o = data.getJSONObject(i);
            if ("artist".equals(kind)) {
                if (same(o.optString("name"), artist) && realDeezerPic(o.optString("picture_medium", null)))
                    return new String[]{o.getString("picture_medium"), o.optString("picture_big", o.optString("picture_xl")), "deezer"};
            } else {
                JSONObject al = "album".equals(kind) ? o : o.optJSONObject("album");
                String title = "album".equals(kind) ? o.optString("title") : o.optString("title");
                JSONObject ar = o.optJSONObject("artist");
                if (al != null && same(title, name) && ar != null && same(ar.optString("name"), artist) && realDeezerPic(al.optString("cover_medium", null)))
                    return new String[]{al.getString("cover_medium"), al.optString("cover_big", al.optString("cover_xl")), "deezer"};
            }
        }
        return null;
    }

    private String[] itunes(String kind, String artist, String name) throws Exception {
        String entity = "album".equals(kind) ? "album" : "song";
        JSONArray res = new JSONObject(get("https://itunes.apple.com/search?entity=" + entity + "&limit=10&term=" + enc(artist + " " + name))).optJSONArray("results");
        if (res == null) return null;
        for (int i = 0; i < res.length(); i++) {
            JSONObject o = res.getJSONObject(i);
            String title = "album".equals(kind) ? o.optString("collectionName") : o.optString("trackName");
            String art = o.optString("artworkUrl100", null);
            if (art != null && same(title, name) && same(o.optString("artistName"), artist))
                return new String[]{art.replace("100x100", "300x300"), art.replace("100x100", "600x600"), "itunes"};
        }
        return null;
    }

    /* ---------------- HTTP + image cache ---------------- */

    /** Large-image URLs saved by version 0.2.0 point at 1000 px files; ask for the smaller size instead. */
    static String smaller(String url) {
        if (url == null) return null;
        return url.replace("/1000x1000-", "/500x500-").replace("/1000x1000bb.", "/600x600bb.");
    }

    private static final class Image {
        final byte[] bytes; final String mime;
        Image(byte[] bytes, String mime) { this.bytes = bytes; this.mime = mime; }
    }

    private Image image(String url, int maxPx) throws Exception {
        File f = new File(cacheDir, sha1(url) + "-" + maxPx + ".webp");
        if (f.exists()) {
            if (System.currentTimeMillis() - f.lastModified() <= KEEP_MS) return new Image(readAll(new FileInputStream(f)), "image/webp");
            //noinspection ResultOfMethodCallIgnored
            f.delete();
        }
        network.acquireUninterruptibly();
        byte[] bytes;
        try {
            bytes = fetch(url);
        } finally {
            network.release();
        }
        if (bytes == null) return null;
        byte[] webp = toWebp(bytes, maxPx);
        if (webp == null) return new Image(bytes, guessMime(url)); // couldn't decode it: show as-is, don't keep
        File tmp = new File(cacheDir, f.getName() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) { out.write(webp); }
        if (!tmp.renameTo(f)) //noinspection ResultOfMethodCallIgnored
            tmp.delete();
        return new Image(webp, "image/webp");
    }

    /** Scales the image down so neither side exceeds maxPx, and encodes it as WebP. */
    static byte[] toWebp(byte[] source, int maxPx) {
        Bitmap bm = BitmapFactory.decodeByteArray(source, 0, source.length);
        if (bm == null) return null;
        try {
            int w = bm.getWidth(), h = bm.getHeight(), side = Math.max(w, h);
            if (side > maxPx) {
                Bitmap scaled = Bitmap.createScaledBitmap(bm, Math.max(1, Math.round(w * (float) maxPx / side)),
                        Math.max(1, Math.round(h * (float) maxPx / side)), true);
                if (scaled != bm) { bm.recycle(); bm = scaled; }
            }
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            @SuppressWarnings("deprecation")
            Bitmap.CompressFormat fmt = Build.VERSION.SDK_INT >= 30 ? Bitmap.CompressFormat.WEBP_LOSSY : Bitmap.CompressFormat.WEBP;
            if (!bm.compress(fmt, WEBP_QUALITY, out)) return null;
            return out.toByteArray();
        } finally {
            bm.recycle();
        }
    }

    private static String get(String url) throws IOException {
        byte[] b = fetch(url);
        if (b == null) throw new IOException("HTTP error for " + url);
        return new String(b, StandardCharsets.UTF_8);
    }

    private static byte[] fetch(String url) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(8000);
        c.setReadTimeout(10000);
        c.setInstanceFollowRedirects(true);
        c.setRequestProperty("User-Agent", UA);
        try {
            if (c.getResponseCode() >= 400) return null;
            return readAll(c.getInputStream());
        } finally {
            c.disconnect();
        }
    }

    private static byte[] readAll(InputStream in) throws IOException {
        try (InputStream i = in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = i.read(buf)) > 0) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }

    private static String enc(String s) throws Exception {
        return URLEncoder.encode(s, "UTF-8").replace("+", "%20");
    }

    private static String sha1(String s) throws Exception {
        byte[] d = MessageDigest.getInstance("SHA-1").digest(s.getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        for (byte b : d) sb.append(String.format("%02x", b));
        return sb.toString();
    }

    private static String guessMime(String url) {
        String u = url.toLowerCase(Locale.ROOT);
        if (u.contains(".png")) return "image/png";
        if (u.contains(".webp")) return "image/webp";
        return "image/jpeg";
    }
}
