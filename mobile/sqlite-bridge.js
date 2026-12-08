// A node:sqlite-compatible facade (prepare().get/all/run, exec) over the app's native
// SQLite bridge (window.TrackFMNative). Calls are synchronous, which the shared code relies on.
export function bridgeDb(native) {
  const call = (fn, ...args) => {
    const out = JSON.parse(native[fn](...args));
    if (out && typeof out === 'object' && !Array.isArray(out) && out.error) {
      throw Object.assign(new Error(out.error), { code: 'SQLITE_ERROR' });
    }
    return out;
  };
  const params = (a) => JSON.stringify(a.map((v) => (typeof v === 'boolean' ? Number(v) : v === undefined ? null : v)));
  return {
    exec(sql) {
      const t = sql.trim().replace(/;$/, '').toUpperCase();
      if (t === 'BEGIN' || t === 'BEGIN TRANSACTION') return call('begin');
      if (t === 'COMMIT') return call('commit');
      if (t === 'ROLLBACK') return call('rollback');
      return call('exec', sql);
    },
    prepare(sql) {
      return {
        get: (...a) => call('query', sql, params(a), 1)[0],
        all: (...a) => call('query', sql, params(a), 0),
        run: (...a) => call('run', sql, params(a)),
      };
    },
  };
}
