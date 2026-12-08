package fm.track.app;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteCursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteQuery;
import android.database.sqlite.SQLiteStatement;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * The app's one SQLite database. The schema comes from assets/schema.sql, generated from the
 * same source the server uses (src/db.js), so both store data identically.
 */
public final class Db {
    private static Db instance;

    public final SQLiteDatabase sql;
    // Compiled write statements, reused across calls (bridge thread only).
    private final Map<String, SQLiteStatement> statements = new LinkedHashMap<String, SQLiteStatement>(64, 0.75f, true) {
        @Override
        protected boolean removeEldestEntry(Map.Entry<String, SQLiteStatement> eldest) {
            if (size() > 100) { eldest.getValue().close(); return true; }
            return false;
        }
    };

    public static synchronized Db get(Context context) {
        if (instance == null) instance = new Db(context.getApplicationContext());
        return instance;
    }

    private Db(Context context) {
        sql = SQLiteDatabase.openOrCreateDatabase(context.getDatabasePath("trackfm.db"), null);
        sql.setForeignKeyConstraintsEnabled(true);
        try {
            execScript(readAsset(context, "schema.sql"));
        } catch (IOException e) {
            throw new IllegalStateException("Missing schema.sql asset — run `npm run build:mobile` before building the app", e);
        }
        sql.execSQL("CREATE TABLE IF NOT EXISTS media_apps (package TEXT PRIMARY KEY, label TEXT NOT NULL, " +
                "enabled INTEGER NOT NULL, last_seen INTEGER NOT NULL)");
    }

    static String readAsset(Context context, String name) throws IOException {
        try (InputStream in = context.getAssets().open(name)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString(StandardCharsets.UTF_8.name());
        }
    }

    /** Runs several ;-separated statements (Android's execSQL only runs the first). */
    public void execScript(String script) {
        for (String stmt : script.split(";\\s*(\\r?\\n|$)")) {
            String s = stripComments(stmt).trim();
            if (s.isEmpty()) continue;
            if (s.toUpperCase(java.util.Locale.ROOT).startsWith("PRAGMA")) continue; // foreign keys are set via the API; journal settings are Android's
            sql.execSQL(s);
        }
    }

    private static String stripComments(String s) {
        StringBuilder out = new StringBuilder();
        for (String line : s.split("\n")) {
            int i = line.indexOf("--");
            out.append(i >= 0 ? line.substring(0, i) : line).append('\n');
        }
        return out.toString();
    }

    /* ---------------- generic, JSON-shaped access used by the JS bridge ---------------- */

    /** Rows as a JSON array of objects. limit 0 = all rows. */
    public String query(String sqlText, JSONArray params, int limit) {
        try (Cursor c = sql.rawQueryWithFactory((db, driver, editTable, query) -> {
            bindAll(query, params);
            return new SQLiteCursor(driver, editTable, query);
        }, sqlText, null, null)) {
            JSONArray rows = new JSONArray();
            String[] cols = c.getColumnNames();
            while (c.moveToNext()) {
                JSONObject row = new JSONObject();
                for (int i = 0; i < cols.length; i++) {
                    switch (c.getType(i)) {
                        case Cursor.FIELD_TYPE_INTEGER: row.put(cols[i], c.getLong(i)); break;
                        case Cursor.FIELD_TYPE_FLOAT: row.put(cols[i], c.getDouble(i)); break;
                        case Cursor.FIELD_TYPE_STRING: row.put(cols[i], c.getString(i)); break;
                        case Cursor.FIELD_TYPE_NULL: row.put(cols[i], JSONObject.NULL); break;
                        default: row.put(cols[i], JSONObject.NULL); // blobs aren't used
                    }
                }
                rows.put(row);
                if (limit > 0 && rows.length() >= limit) break;
            }
            return rows.toString();
        } catch (JSONException e) {
            throw new RuntimeException(e);
        }
    }

    /** INSERT/UPDATE/DELETE. Returns {"changes":n,"lastInsertRowid":id}. */
    public String run(String sqlText, JSONArray params) {
        SQLiteStatement st = statements.get(sqlText);
        if (st == null) {
            st = sql.compileStatement(sqlText);
            statements.put(sqlText, st);
        }
        st.clearBindings();
        bindAll(st, params);
        String head = sqlText.trim().toUpperCase(java.util.Locale.ROOT);
        long changes, rowid = 0;
        if (head.startsWith("INSERT") || head.startsWith("REPLACE")) {
            rowid = st.executeInsert(); // -1 when INSERT OR IGNORE skipped the row
            changes = rowid == -1 ? 0 : 1;
        } else if (head.startsWith("UPDATE") || head.startsWith("DELETE")) {
            changes = st.executeUpdateDelete();
        } else {
            st.execute();
            changes = 0;
        }
        return "{\"changes\":" + changes + ",\"lastInsertRowid\":" + rowid + "}";
    }

    private static void bindAll(android.database.sqlite.SQLiteProgram p, JSONArray params) {
        if (params == null) return;
        for (int i = 0; i < params.length(); i++) {
            Object v = params.opt(i);
            int idx = i + 1;
            if (v == null || v == JSONObject.NULL) p.bindNull(idx);
            else if (v instanceof Integer || v instanceof Long) p.bindLong(idx, ((Number) v).longValue());
            else if (v instanceof Number) {
                double d = ((Number) v).doubleValue();
                if (d == Math.rint(d) && Math.abs(d) < 9e15) p.bindLong(idx, (long) d);
                else p.bindDouble(idx, d);
            } else if (v instanceof Boolean) p.bindLong(idx, ((Boolean) v) ? 1 : 0);
            else p.bindString(idx, v.toString());
        }
    }
}
