package fm.track.app;

import android.Manifest;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Log;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/**
 * window.TrackFMNative: what the web UI can ask of the phone. The database methods are
 * synchronous and JSON-in/JSON-out; mobile/sqlite-bridge.js wraps them to look like node:sqlite,
 * so the server's own code runs unchanged in the app. Errors come back as {"error": "..."}.
 *
 * All calls arrive on the WebView's single JavaBridge thread, so a transaction begun by one
 * call is still current for the next.
 */
final class NativeBridge {
    private final Activity activity;
    private final Db db;

    NativeBridge(Activity activity) {
        this.activity = activity;
        this.db = Db.get(activity);
    }

    private static String error(Exception e) {
        Log.w("TrackFM", "bridge error", e);
        return "{\"error\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}";
    }

    /* ---------------- database ---------------- */

    @JavascriptInterface
    public String query(String sql, String params, int limit) {
        try { return db.query(sql, new JSONArray(params), limit); } catch (Exception e) { return error(e); }
    }

    @JavascriptInterface
    public String run(String sql, String params) {
        try { return db.run(sql, new JSONArray(params)); } catch (Exception e) { return error(e); }
    }

    @JavascriptInterface
    public String exec(String sql) {
        try { db.execScript(sql); return "{}"; } catch (Exception e) { return error(e); }
    }

    @JavascriptInterface
    public String begin() {
        try { db.sql.beginTransaction(); return "{}"; } catch (Exception e) { return error(e); }
    }

    @JavascriptInterface
    public String commit() {
        try { db.sql.setTransactionSuccessful(); db.sql.endTransaction(); return "{}"; } catch (Exception e) { return error(e); }
    }

    @JavascriptInterface
    public String rollback() {
        try { if (db.sql.inTransaction()) db.sql.endTransaction(); return "{}"; } catch (Exception e) { return error(e); }
    }

    /* ---------------- phone scrobbling ---------------- */

    @JavascriptInterface
    public String scrobblerStatus() {
        try {
            JSONObject out = new JSONObject();
            out.put("granted", ScrobbleListener.hasAccess(activity));
            out.put("sdk", Build.VERSION.SDK_INT);
            JSONArray apps = new JSONArray();
            try (Cursor c = db.sql.rawQuery("SELECT package, label, enabled FROM media_apps ORDER BY enabled DESC, last_seen DESC", null)) {
                while (c.moveToNext()) {
                    apps.put(new JSONObject().put("package", c.getString(0)).put("label", c.getString(1)).put("enabled", c.getInt(2) == 1));
                }
            }
            out.put("apps", apps);
            return out.toString();
        } catch (Exception e) { return error(e); }
    }

    @JavascriptInterface
    public void setAppEnabled(String pkg, boolean enabled) {
        db.sql.execSQL("UPDATE media_apps SET enabled = ? WHERE package = ?", new Object[]{enabled ? 1 : 0, pkg});
    }

    @JavascriptInterface
    public void openScrobblerSettings() {
        activity.runOnUiThread(() -> {
            Intent i;
            if (Build.VERSION.SDK_INT >= 30) {
                i = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS);
                i.putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME,
                        new android.content.ComponentName(activity, ScrobbleListener.class).flattenToString());
            } else {
                i = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
            }
            try { activity.startActivity(i); }
            catch (Exception e) { activity.startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)); }
        });
    }

    /** App info screen, where Android 13+ hides "Allow restricted settings" for sideloaded apps. */
    @JavascriptInterface
    public void openAppInfo() {
        activity.runOnUiThread(() -> activity.startActivity(
                new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + activity.getPackageName()))));
    }

    /* ---------------- files ---------------- */

    /** Saves text to the phone's Downloads folder. Returns {"ok":true,"name":…} or {"error":…}. */
    @JavascriptInterface
    public String saveFile(String name, String mime, String text) {
        try {
            byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
            String safe = name.replaceAll("[\\\\/:*?\"<>|]", "_");
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.Downloads.DISPLAY_NAME, safe);
                v.put(MediaStore.Downloads.MIME_TYPE, mime);
                v.put(MediaStore.Downloads.IS_PENDING, 1);
                Uri uri = activity.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (uri == null) throw new IllegalStateException("Couldn't create the file");
                try (OutputStream out = activity.getContentResolver().openOutputStream(uri)) { out.write(bytes); }
                v.clear();
                v.put(MediaStore.Downloads.IS_PENDING, 0);
                activity.getContentResolver().update(uri, v, null, null);
            } else {
                if (activity.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
                    activity.runOnUiThread(() -> activity.requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, 2));
                    return "{\"error\":\"Allow storage access, then try again.\"}";
                }
                File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                //noinspection ResultOfMethodCallIgnored
                dir.mkdirs();
                try (FileOutputStream out = new FileOutputStream(new File(dir, safe))) { out.write(bytes); }
            }
            return new JSONObject().put("ok", true).put("name", safe).toString();
        } catch (Exception e) { return error(e); }
    }

    @JavascriptInterface
    public String appVersion() {
        return BuildInfo.VERSION;
    }
}
