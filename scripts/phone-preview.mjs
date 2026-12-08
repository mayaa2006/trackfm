// Preview the Android app's UI in a desktop browser, without a phone.
//
//   npm run preview:phone   →  http://localhost:3100
//
// Serves the same bundled files the APK ships, and stands in for the native side:
// window.TrackFMNative is backed by SQLite in this process (via synchronous requests,
// as the real bridge is synchronous), and phone-scrobbling status is simulated.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMobile } from './build-mobile.mjs';
import { createFakeNative } from '../test/helpers/fake-native.js';

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

const NATIVE_SHIM = `
(() => {
  const call = (fn, ...args) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/__bridge', false);
    x.send(JSON.stringify({ fn, args }));
    return x.responseText;
  };
  window.TrackFMNative = {
    query: (s, p, l) => call('query', s, p, l), run: (s, p) => call('run', s, p), exec: (s) => call('exec', s),
    begin: () => call('begin'), commit: () => call('commit'), rollback: () => call('rollback'),
    scrobblerStatus: () => call('scrobblerStatus'), setAppEnabled: (p, e) => call('setAppEnabled', p, e),
    openScrobblerSettings: () => { call('grant'); setTimeout(() => dispatchEvent(new Event('trackfm:resume')), 300); },
    saveFile: (name, mime, text) => call('saveFile', name, mime, text), appVersion: () => 'preview', openAppInfo: () => {},
  };
})();
`;

export async function startPhonePreview({ port = 3100, dbFile = ':memory:' } = {}) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'trackfm-preview-'));
  const { webDir } = await buildMobile({ outDir: out, quiet: true });
  const native = createFakeNative(path.join(out, 'schema.sql'), dbFile);
  const phone = {
    granted: false,
    apps: [
      { package: 'com.spotify.music', label: 'Spotify', enabled: true },
      { package: 'com.google.android.youtube', label: 'YouTube', enabled: false },
    ],
    saved: [],
  };
  const handlers = {
    ...native,
    scrobblerStatus: () => JSON.stringify({ granted: phone.granted, sdk: 34, apps: phone.granted ? phone.apps : [] }),
    setAppEnabled: (pkg, on) => { const a = phone.apps.find((x) => x.package === pkg); if (a) a.enabled = !!on; return '{}'; },
    grant: () => { phone.granted = true; return '{}'; },
    saveFile: (name, mime, text) => { phone.saved.push({ name, mime, size: text.length }); return JSON.stringify({ ok: true }); },
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/__bridge') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const { fn, args } = JSON.parse(body);
        res.end(handlers[fn].apply(native, args));
      });
      return;
    }
    if (url.pathname === '/__native.js') { res.setHeader('content-type', 'text/javascript'); return res.end(NATIVE_SHIM); }
    if (url.pathname.startsWith('/api/art/')) { res.statusCode = 404; return res.end(); } // the phone fetches art natively
    let file = path.join(webDir, path.normalize(url.pathname).replace(/^(\.\.[/\\])+/, ''));
    if (!file.startsWith(webDir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(webDir, 'index.html');
    let data = fs.readFileSync(file);
    if (file.endsWith('index.html')) data = data.toString().replace('<link rel="stylesheet"', '<script src="/__native.js"></script>\n  <link rel="stylesheet"');
    res.setHeader('content-type', MIME[path.extname(file)] || 'application/octet-stream');
    res.end(data);
  });
  await new Promise((r) => server.listen(port, r));
  return { server, native, phone, url: `http://localhost:${server.address().port}` };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { url } = await startPhonePreview({ port: Number(process.env.PORT) || 3100, dbFile: process.env.DATABASE_FILE || ':memory:' });
  console.log(`Phone app preview: ${url}`);
}
