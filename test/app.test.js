import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';
import { openDatabase } from '../src/db.js';
import { createApp, loadConfig } from '../src/app.js';
import { normaliseEntry } from '../src/import/spotify.js';
import { passesScrobbleRule } from '../src/scrobbles.js';

let server, base, db;

before(async () => {
  db = openDatabase(':memory:');
  const config = loadConfig({ PORT: '0' });
  const { app } = createApp(db, config);
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  config.publicUrl = base;
});
after(() => server?.close());

/** Tiny cookie-keeping client. */
function client() {
  let cookie = '';
  return async (path, { method = 'GET', body, form, headers = {} } = {}) => {
    const h = { ...headers };
    if (cookie) h.cookie = cookie;
    let payload;
    if (form) payload = form;
    else if (body !== undefined) { payload = JSON.stringify(body); h['content-type'] = 'application/json'; }
    const res = await fetch(base + path, { method, headers: h, body: payload, redirect: 'manual' });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data };
  };
}

const iso = (y, mo, d, h, mi) => new Date(Date.UTC(y, mo - 1, d, h, mi)).toISOString().replace('.000', '');

const extendedHistory = [
  { ts: iso(2019, 5, 1, 12, 4), ms_played: 240000, master_metadata_track_name: 'Song A', master_metadata_album_artist_name: 'Band One', master_metadata_album_album_name: 'Album X', spotify_track_uri: 'spotify:track:a', skipped: false },
  { ts: iso(2019, 5, 1, 12, 8), ms_played: 200000, master_metadata_track_name: 'Song B', master_metadata_album_artist_name: 'Band One', master_metadata_album_album_name: 'Album X', spotify_track_uri: 'spotify:track:b', skipped: false },
  { ts: iso(2019, 5, 1, 12, 9), ms_played: 5000, master_metadata_track_name: 'Song C', master_metadata_album_artist_name: 'Band Two', master_metadata_album_album_name: 'Album Y', skipped: true },
  { ts: iso(2019, 5, 1, 12, 30), ms_played: 1800000, master_metadata_track_name: null, master_metadata_album_artist_name: null, episode_name: 'Ep 1', episode_show_name: 'Some Podcast' },
  { ts: iso(2019, 5, 2, 9, 0), ms_played: 180000, master_metadata_track_name: 'Song D', master_metadata_album_artist_name: 'band two', master_metadata_album_album_name: 'Album Y', skipped: false },
];
const basicHistory = [
  { endTime: '2024-02-10 20:15', artistName: 'Band Three', trackName: 'Song E', msPlayed: 210000 },
  { endTime: '2024-02-10 20:19', artistName: 'Band One', trackName: 'Song A', msPlayed: 230000 },
  { endTime: '2024-02-10 20:20', artistName: 'Band One', trackName: 'Song B', msPlayed: 12000 },
];

test('parses both Spotify export formats', () => {
  const ext = normaliseEntry(extendedHistory[0]);
  assert.equal(ext.play.artist, 'Band One');
  assert.equal(ext.play.album, 'Album X');
  // ts is the END of playback; the scrobble is stamped with the start
  assert.equal(ext.play.ts, Date.UTC(2019, 4, 1, 12, 4) / 1000 - 240);
  assert.deepEqual(normaliseEntry(extendedHistory[3]), { skip: 'podcast' });
  const basic = normaliseEntry(basicHistory[0]);
  assert.equal(basic.play.ts, Date.UTC(2024, 1, 10, 20, 15) / 1000 - 210);
  assert.deepEqual(normaliseEntry({ endTime: '2024-01-01 00:00', podcastName: 'P', episodeName: 'E', msPlayed: 1 }), { skip: 'podcast' });
});

test('scrobble rule', () => {
  assert.equal(passesScrobbleRule(29000, null), false);
  assert.equal(passesScrobbleRule(31000, null), true);
  assert.equal(passesScrobbleRule(60000, 300000), false); // under half, under 4 min
  assert.equal(passesScrobbleRule(240000, 600000), true); // 4 minutes is always enough
});

test('register, import Spotify history, browse stats', async () => {
  const c = client();
  let r = await c('/api/register', { method: 'POST', body: { username: 'maya', password: 'correct horse' } });
  assert.equal(r.status, 201);

  // Upload a .zip like the one Spotify emails, containing the extended history
  const zip = zipSync({
    'Spotify Extended Streaming History/Streaming_History_Audio_2019_0.json': strToU8(JSON.stringify(extendedHistory)),
    'Spotify Extended Streaming History/ReadMeFirst_ExtendedStreamingHistory.pdf': strToU8('not json'),
  });
  const fd = new FormData();
  fd.append('files', new Blob([zip]), 'my_spotify_data.zip');
  r = await c('/api/import/spotify', { method: 'POST', form: fd });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.entries, 5);
  assert.equal(r.data.imported, 3);
  assert.equal(r.data.skipped_short, 1);
  assert.equal(r.data.skipped_podcast, 1);

  // Basic account-data JSON; "Song A" by "Band One" in 2024 is a new play, Song B is too short
  const fd2 = new FormData();
  fd2.append('files', new Blob([JSON.stringify(basicHistory)]), 'StreamingHistory_music_0.json');
  r = await c('/api/import/spotify', { method: 'POST', form: fd2 });
  assert.equal(r.data.imported, 2);
  assert.equal(r.data.skipped_short, 1);

  // Re-importing the same data adds nothing
  const fd3 = new FormData();
  fd3.append('files', new Blob([JSON.stringify(basicHistory)]), 'StreamingHistory_music_0.json');
  r = await c('/api/import/spotify', { method: 'POST', form: fd3 });
  assert.equal(r.data.imported, 0);
  assert.equal(r.data.skipped_duplicate, 2);

  r = await c('/api/users/maya/top/artists?period=overall');
  assert.deepEqual(r.data.items.map((a) => [a.name, a.plays]), [['Band One', 3], ['Band Three', 1], ['band two', 1]]);

  r = await c('/api/users/maya/top/artists?period=2019');
  assert.equal(r.data.items.length, 2, 'artist names are matched case-insensitively');

  r = await c('/api/users/maya/stats?period=overall');
  assert.equal(r.data.totals.scrobbles, 5);
  assert.deepEqual(r.data.years.map((y) => y.year), ['2019', '2024']);

  r = await c('/api/users/maya/recent?limit=2');
  assert.equal(r.data.total, 5);
  assert.equal(r.data.items[0].track, 'Song A');

  r = await c('/api/artist/band%20one');
  assert.equal(r.data.stats.plays, 3);
  assert.equal(r.data.topAlbums[0].name, 'Album X');

  // Undo the first import
  r = await c('/api/imports');
  const first = r.data.items.find((i) => i.imported === 3);
  r = await c(`/api/imports/${first.id}`, { method: 'DELETE' });
  r = await c('/api/users/maya/stats?period=overall');
  assert.equal(r.data.totals.scrobbles, 2);

  r = await c('/api/export');
  assert.match(r.data, /^timestamp,date_utc,artist,track,album,ms_played,source\n/);
  assert.equal(r.data.trim().split('\n').length, 3);
});

test('Last.fm-compatible scrobbling API', async () => {
  const c = client();
  await c('/api/register', { method: 'POST', body: { username: 'lfmuser', password: 'password123' } });
  const sig = crypto.createHash('md5').update('x').digest('hex');
  let r = await c('/2.0/?format=json', { method: 'POST', form: new URLSearchParams({ method: 'auth.getMobileSession', username: 'lfmuser', password: 'password123', api_key: 'k', api_sig: sig }) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const sk = r.data.session.key;

  const t = Math.floor(Date.now() / 1000) - 600;
  r = await c('/2.0/', { method: 'POST', form: new URLSearchParams({ method: 'track.scrobble', sk, 'artist[0]': 'Lfm Artist', 'track[0]': 'One', 'timestamp[0]': String(t), 'artist[1]': 'Lfm Artist', 'track[1]': 'Two', 'timestamp[1]': String(t + 200), 'album[1]': 'LP' }) });
  assert.match(r.data, /<scrobbles accepted="2" ignored="0">/);

  r = await c('/2.0/?format=json', { method: 'POST', form: new URLSearchParams({ method: 'track.updateNowPlaying', sk, artist: 'Lfm Artist', track: 'Three', duration: '200' }) });
  assert.ok(r.data.nowplaying);

  r = await c('/api/users/lfmuser');
  assert.equal(r.data.totals.scrobbles, 2);
  assert.equal(r.data.nowPlaying.track, 'Three');

  r = await c('/2.0/?format=json', { method: 'POST', form: new URLSearchParams({ method: 'track.scrobble', sk: 'nope', artist: 'a', track: 'b', timestamp: String(t) }) });
  assert.equal(r.data.error, 9);
});

test('ListenBrainz-compatible API and social features', async () => {
  const c = client();
  await c('/api/register', { method: 'POST', body: { username: 'lbuser', password: 'password123' } });
  const me = await c('/api/me');
  const token = me.data.apiToken;
  let r = await c('/1/validate-token', { headers: { authorization: `Token ${token}` } });
  assert.equal(r.data.valid, true);
  const t = Math.floor(Date.now() / 1000) - 300;
  r = await c('/1/submit-listens', {
    method: 'POST', headers: { authorization: `Token ${token}` },
    body: { listen_type: 'single', payload: [{ listened_at: t, track_metadata: { artist_name: 'Band One', track_name: 'Song A', release_name: 'Album X' } }] },
  });
  assert.equal(r.data.status, 'ok');

  // Follow maya and compare taste (both have Band One / Song A)
  r = await c('/api/users/maya/follow', { method: 'POST' });
  assert.equal(r.status, 200);
  r = await c('/api/users/maya');
  assert.equal(r.data.isFollowing, true);
  assert.ok(r.data.compatibility.score > 0);
  assert.deepEqual(r.data.compatibility.sharedArtists, ['Band One']);

  r = await c('/api/feed');
  assert.equal(r.data.items[0].username, 'maya');

  r = await c('/api/charts?period=overall');
  assert.ok(r.data.artists.some((a) => a.name === 'Band One' && a.listeners >= 2));

  r = await c('/api/love', { method: 'POST', body: { artist: 'Band One', track: 'Song A' } });
  r = await c('/api/users/lbuser/loved');
  assert.equal(r.data.items[0].track, 'Song A');

  r = await c('/api/search?q=band');
  assert.ok(r.data.artists.length >= 2);

  // Private profiles are hidden from others
  await c('/api/me', { method: 'PATCH', body: { isPrivate: true } });
  const other = client();
  r = await other('/api/users/lbuser/recent');
  assert.equal(r.status, 403);
});

test('cross-origin writes are refused', async () => {
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 403);
});
