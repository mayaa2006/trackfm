// A stand-in for the Android app's native SQLite bridge (NativeBridge.java), with the same
// method names and JSON-in/JSON-out behaviour, backed by node:sqlite. Used by tests.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';

export function createFakeNative(schemaFile, file = ':memory:') {
  const db = new DatabaseSync(file);
  db.exec(fs.readFileSync(schemaFile, 'utf8'));
  const cache = new Map();
  const stmt = (sql) => { let s = cache.get(sql); if (!s) { s = db.prepare(sql); cache.set(sql, s); } return s; };
  const safe = (fn) => { try { return JSON.stringify(fn()); } catch (e) { return JSON.stringify({ error: e.message }); } };
  let inTx = 0;
  return {
    db,
    calls: 0,
    query(sql, params, limit) {
      this.calls++;
      return safe(() => {
        const rows = stmt(sql).all(...JSON.parse(params)).map((r) => ({ ...r }));
        return limit > 0 ? rows.slice(0, limit) : rows;
      });
    },
    run(sql, params) {
      this.calls++;
      return safe(() => {
        const r = stmt(sql).run(...JSON.parse(params));
        const isInsert = /^\s*(INSERT|REPLACE)/i.test(sql);
        // Mirror Android: executeInsert() gives -1 when nothing was inserted.
        return { changes: r.changes, lastInsertRowid: isInsert && r.changes === 0 ? -1 : Number(r.lastInsertRowid) };
      });
    },
    exec(sql) { return safe(() => { db.exec(sql); return { ok: true }; }); },
    begin() { return safe(() => { if (inTx++ === 0) db.exec('BEGIN'); return { ok: true }; }); },
    commit() { return safe(() => { if (--inTx === 0) db.exec('COMMIT'); return { ok: true }; }); },
    rollback() { return safe(() => { inTx = 0; db.exec('ROLLBACK'); return { ok: true }; }); },
  };
}
