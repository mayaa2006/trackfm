// Runs the phone app's bundled in-app API (what ships in the APK) against a fake native bridge.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipSync, strToU8 } from 'fflate';
import { buildMobile } from '../scripts/build-mobile.mjs';
import { createFakeNative } from './helpers/fake-native.js';

let createLocalApi, schemaFile;

before(async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'trackfm-mobile-'));
  await buildMobile({ outDir: out, quiet: true });
  schemaFile = path.join(out, 'schema.sql');
  ({ createLocalApi } = await import(path.join(out, 'web/js/local-api.js')));
});

const iso = (y, mo, d, h, mi) => new Date(Date.UTC(y, mo - 1, d, h, mi)).toISOString();
const history = Array.from({ length: 300 }, (_, i) => ({
  ts: iso(2020, 1, 1 + Math.floor(i / 20), 10, (i % 20) * 3 + 3),
  ms_played: i % 10 === 0 ? 5000 : 170000,
  master_metadata_track_name: `Song ${i % 15}`,
  master_metadata_album_artist_name: ['Alpha', 'Beta', 'Gamma'][i % 3],
  master_metadata_album_album_name: `LP ${i % 3}`,
  spotify_track_uri: `spotify:track:${i % 15}`,
}));

test('single-user setup, Spotify import with progress, stats, export and restore', async () => {
  const native = createFakeNative(schemaFile);
  const progress = [];
  const local = createLocalApi(native, { onImportProgress: (p) => progress.push(p) });
  const { api } = local;

  let r = await api('/me');
  assert.equal(r.data.user, null);
  assert.equal(r.data.config.local, true);

  r = await api('/local/setup', { method: 'POST', body: { username: 'bad name!' } });
  assert.equal(r.status, 400);
  r = await api('/local/setup', { method: 'POST', body: { username: 'maya' } });
  assert.equal(r.status, 201);
  r = await api('/me');
  assert.equal(r.data.user.username, 'maya');

  const fd = new FormData();
  const zip = zipSync({ 'Spotify Extended Streaming History/Streaming_History_Audio_2020.json': strToU8(JSON.stringify(history)) });
  fd.append('files', new File([zip], 'my_spotify_data.zip'));
  fd.append('minSeconds', '30');
  r = await api('/import/spotify', { method: 'POST', body: fd });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.imported, 270);
  assert.equal(r.data.skipped_short, 30);
  assert.ok(progress.length >= 1 && progress.at(-1).done === progress.at(-1).total);

  r = await api('/users/maya/top/artists?period=overall');
  assert.deepEqual(r.data.items.map((a) => a.plays), [90, 90, 90]);
  r = await api('/users/maya/stats?period=2020&tz=60');
  assert.equal(r.data.totals.scrobbles, 270);
  r = await api('/artist/Alpha');
  assert.ok(r.data.similar.length > 0);
  r = await api('/users/maya/recent?limit=5');
  assert.equal(r.data.total, 270);

  // Manual scrobble, love, edit, delete
  r = await api('/scrobbles', { method: 'POST', body: { artist: 'Delta', track: 'New', ts: Math.floor(Date.now() / 1000) - 60 } });
  assert.equal(r.status, 201);
  r = await api('/love', { method: 'POST', body: { artist: 'Delta', track: 'New' } });
  r = await api('/users/maya/recent?limit=1');
  assert.equal(r.data.items[0].loved, true);
  r = await api(`/scrobbles/${r.data.items[0].id}`, { method: 'PATCH', body: { track: 'Newer' } });
  assert.equal(r.status, 200);

  // Export JSON, wipe, restore from the export
  r = await api('/export?format=json');
  assert.match(r.headers['content-disposition'], /attachment; filename="trackfm-maya-.*\.json"/);
  const exported = r.data;
  assert.equal(exported.length, 271);
  r = await api('/local/clear-history', { method: 'POST' });
  r = await api('/users/maya/stats?period=overall');
  assert.equal(r.data.totals.scrobbles, 0);

  const fd2 = new FormData();
  fd2.append('files', new File([JSON.stringify(exported)], 'trackfm-maya.json'));
  fd2.append('minSeconds', '30');
  r = await api('/import/spotify', { method: 'POST', body: fd2 });
  assert.equal(r.data.imported, 271, JSON.stringify(r.data));
  r = await api('/users/maya/stats?period=overall');
  assert.equal(r.data.totals.scrobbles, 271);
  assert.ok(r.data.sources.some((s) => s.source === 'manual'), 'original sources are kept on restore');

  r = await api('/local/rename', { method: 'POST', body: { username: 'maya_s' } });
  r = await api('/users/maya_s');
  assert.equal(r.status, 200);

  r = await api('/no/such/thing');
  assert.equal(r.status, 404);
});

test('import uses few bridge calls per play thanks to catalog caching', async () => {
  const native = createFakeNative(schemaFile);
  const { api } = createLocalApi(native);
  await api('/local/setup', { method: 'POST', body: { username: 'perf' } });
  const fd = new FormData();
  fd.append('files', new File([JSON.stringify(history)], 'Streaming_History_Audio_2020.json'));
  native.calls = 0;
  const r = await api('/import/spotify', { method: 'POST', body: fd });
  assert.equal(r.data.imported, 270);
  assert.ok(native.calls < 270 * 2.5, `expected < ${270 * 2.5} bridge calls, got ${native.calls}`);
});
