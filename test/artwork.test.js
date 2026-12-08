import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';
import { createArtwork, normName } from '../src/artwork.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('normName ignores case, accents, "the" and edition suffixes', () => {
  assert.equal(normName('The Beatles'), normName('beatles'));
  assert.equal(normName('Sigur Rós'), normName('sigur ros'));
  assert.equal(normName('OK Computer (Remastered)'), normName('OK Computer'));
  assert.equal(normName('Rumours - 2004 Remaster'), normName('Rumours'));
});

test('falls back through providers, rejects wrong matches and caches results', async () => {
  const db = openDatabase(':memory:');
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    const u = new URL(url);
    if (u.host === 'api.deezer.com' && u.pathname === '/search/album') {
      // Deezer only knows a different artist's album with the same title
      return json({ data: [{ title: 'Discovery', artist: { name: 'Someone Else' }, cover_medium: 'https://cdn/x/250.jpg', cover_xl: 'https://cdn/x/1000.jpg' }] });
    }
    if (u.host === 'itunes.apple.com') {
      return json({ results: [{ collectionName: 'Discovery', artistName: 'Daft Punk', artworkUrl100: 'https://is1/abc/100x100bb.jpg' }] });
    }
    if (u.host === 'api.deezer.com' && u.pathname === '/search/artist') {
      return json({ data: [{ name: 'Daft Punk', picture_medium: 'https://cdn/images/artist/abc/250.jpg', picture_xl: 'https://cdn/images/artist/abc/1000.jpg' }] });
    }
    return json({}, 404);
  };
  const art = createArtwork(db, {}, fetchImpl);

  const album = await art.resolve('album', { artist: 'Daft Punk', name: 'Discovery' });
  assert.equal(album.source, 'itunes');
  assert.equal(album.small, 'https://is1/abc/300x300bb.jpg');
  assert.equal(album.large, 'https://is1/abc/1000x1000bb.jpg');

  const n = calls.length;
  const again = await art.resolve('album', { artist: 'daft punk', name: 'DISCOVERY' });
  assert.equal(again.small, album.small);
  assert.equal(calls.length, n, 'second lookup is served from the cache');

  const artist = await art.resolve('artist', { artist: 'Daft Punk' });
  assert.equal(artist.source, 'deezer');

  // Nothing anywhere: a miss is cached too
  const none = await art.resolve('artist', { artist: 'Unknown Garage Band' });
  assert.equal(none, null);
  const m = calls.length;
  assert.equal(await art.resolve('artist', { artist: 'Unknown Garage Band' }), null);
  assert.equal(calls.length, m);
});

test('Deezer placeholder pictures are treated as missing', async () => {
  const db = openDatabase(':memory:');
  const art = createArtwork(db, {}, async (url) => (String(url).includes('deezer')
    ? json({ data: [{ name: 'Tiny Band', picture_medium: 'https://e-cdns-images.dzcdn.net/images/artist//250x250-000000-80-0-0.jpg' }] })
    : json({}, 404)));
  assert.equal(await art.resolve('artist', { artist: 'Tiny Band' }), null);
});
