// Cover art and artist pictures from public music APIs, cached in SQLite.
//
// Lookup order:
//   artists: Spotify (if keys are set) → Deezer
//   albums:  Spotify → Deezer → iTunes → MusicBrainz + Cover Art Archive
//   tracks:  Spotify → Deezer → iTunes (the cover of the album the track is on)
// Deezer, iTunes, MusicBrainz and the Cover Art Archive need no API keys.
// The browser loads images straight from the providers' CDNs; TrackFM only stores URLs.
import { now } from './db.js';

const FOUND_TTL = 90 * 86400;   // re-check found images after 90 days
const MISS_TTL = 7 * 86400;     // retry lookups that found nothing after a week
const UA_BASE = 'TrackFM/0.1 (self-hosted music scrobbler)';

/** Loose name comparison: case, accents, punctuation, "the", "&"/"and" and edition suffixes ignored. */
export function normName(s) {
  return String(s || '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s*[([][^)\]]*(remaster|deluxe|edition|version|expanded|anniversary|bonus|mono|stereo|live|explicit)[^)\]]*[)\]]/g, '')
    .replace(/\s+-\s+.*(remaster|deluxe|edition|version).*$/g, '')
    .replace(/&/g, 'and')
    .replace(/^the\s+/, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}
const same = (a, b) => {
  const x = normName(a), y = normName(b);
  return !!x && !!y && (x === y || (x.length > 3 && y.length > 3 && (x.includes(y) || y.includes(x))));
};

export function createArtwork(db, config, fetchImpl = globalThis.fetch) {
  db.exec(`CREATE TABLE IF NOT EXISTS artwork (
    kind TEXT NOT NULL, key TEXT NOT NULL, small TEXT, large TEXT, source TEXT,
    fetched_at INTEGER NOT NULL, PRIMARY KEY (kind, key))`);
  const getRow = db.prepare('SELECT * FROM artwork WHERE kind = ? AND key = ?');
  const putRow = db.prepare(`INSERT INTO artwork (kind, key, small, large, source, fetched_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(kind, key) DO UPDATE SET small = excluded.small, large = excluded.large, source = excluded.source, fetched_at = excluded.fetched_at`);
  const enabled = config.artwork !== false;
  // MusicBrainz asks clients to identify themselves; admins can add a contact via ARTWORK_CONTACT.
  const UA = config.artworkContact ? `TrackFM/0.1 ( ${config.artworkContact} )` : UA_BASE;

  const getJson = async (url, headers = {}) => {
    const res = await fetchImpl(url, { headers: { 'User-Agent': UA, Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`${new URL(url).host} returned ${res.status}`);
    return res.json();
  };

  /* ---------- Spotify (client-credentials; only when keys are configured) ---------- */
  let spotifyToken = null;
  async function spotify(path) {
    if (!config.spotifyClientId || !config.spotifyClientSecret) return null;
    if (!spotifyToken || spotifyToken.expires < Date.now()) {
      const res = await fetchImpl('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: {
          Authorization: 'Basic ' + Buffer.from(`${config.spotifyClientId}:${config.spotifyClientSecret}`).toString('base64'),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: 'grant_type=client_credentials',
      });
      if (!res.ok) return null;
      const t = await res.json();
      spotifyToken = { value: t.access_token, expires: Date.now() + (t.expires_in - 60) * 1000 };
    }
    return getJson(`https://api.spotify.com/v1${path}`, { Authorization: `Bearer ${spotifyToken.value}` });
  }
  const spImages = (imgs) => (imgs?.length ? { small: (imgs.find((i) => i.width && i.width <= 320) || imgs[imgs.length - 1]).url, large: imgs[0].url } : null);

  /* ---------- MusicBrainz: max 1 request per second ---------- */
  let mbChain = Promise.resolve();
  const mbJson = (url) => {
    const p = mbChain.then(() => getJson(url));
    mbChain = p.catch(() => {}).then(() => new Promise((r) => setTimeout(r, 1100)));
    return p;
  };

  const deezerPic = (small, large) => (small && !/\/images\/(artist|cover)\/\//.test(small) ? { small, large } : null);

  const providers = {
    artist: [
      ['spotify', async ({ artist }) => {
        const r = await spotify(`/search?type=artist&limit=5&q=${encodeURIComponent(artist)}`);
        const hit = r?.artists?.items?.find((a) => same(a.name, artist));
        return hit && spImages(hit.images);
      }],
      ['deezer', async ({ artist }) => {
        const r = await getJson(`https://api.deezer.com/search/artist?limit=5&q=${encodeURIComponent(artist)}`);
        const hit = r.data?.find((a) => same(a.name, artist));
        return hit && deezerPic(hit.picture_medium, hit.picture_xl || hit.picture_big);
      }],
    ],
    album: [
      ['spotify', async ({ artist, name }) => {
        const r = await spotify(`/search?type=album&limit=5&q=${encodeURIComponent(`album:${name} artist:${artist}`)}`);
        const hit = r?.albums?.items?.find((a) => same(a.name, name) && a.artists?.some((x) => same(x.name, artist)));
        return hit && spImages(hit.images);
      }],
      ['deezer', async ({ artist, name }) => {
        const r = await getJson(`https://api.deezer.com/search/album?limit=10&q=${encodeURIComponent(`artist:"${artist}" album:"${name}"`)}`);
        const hit = r.data?.find((a) => same(a.title, name) && same(a.artist?.name, artist));
        return hit && deezerPic(hit.cover_medium, hit.cover_xl || hit.cover_big);
      }],
      ['itunes', async ({ artist, name }) => {
        const r = await getJson(`https://itunes.apple.com/search?entity=album&limit=10&term=${encodeURIComponent(`${artist} ${name}`)}`);
        const hit = r.results?.find((a) => same(a.collectionName, name) && same(a.artistName, artist));
        return hit?.artworkUrl100 && { small: hit.artworkUrl100.replace('100x100', '300x300'), large: hit.artworkUrl100.replace('100x100', '1000x1000') };
      }],
      ['coverartarchive', async ({ artist, name }) => {
        const q = `releasegroup:"${name.replace(/"/g, '')}" AND artist:"${artist.replace(/"/g, '')}"`;
        const r = await mbJson(`https://musicbrainz.org/ws/2/release-group?fmt=json&limit=5&query=${encodeURIComponent(q)}`);
        const hit = r['release-groups']?.find((g) => same(g.title, name) && g['artist-credit']?.some((c) => same(c.name || c.artist?.name, artist)));
        if (!hit) return null;
        // The CAA serves a 404 when there's no front cover; probe once so we don't cache a broken link.
        const url = `https://coverartarchive.org/release-group/${hit.id}/front`;
        const probe = await fetchImpl(`${url}-250`, { method: 'HEAD', redirect: 'manual', headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(8000) });
        return probe.status < 400 ? { small: `${url}-250`, large: `${url}-1200` } : null;
      }],
    ],
    track: [
      ['spotify', async ({ artist, name, spotifyUri }) => {
        const id = /^spotify:track:([A-Za-z0-9]+)$/.exec(spotifyUri || '')?.[1];
        if (id) {
          const t = await spotify(`/tracks/${id}`);
          if (t?.album) return spImages(t.album.images);
        }
        const r = await spotify(`/search?type=track&limit=5&q=${encodeURIComponent(`track:${name} artist:${artist}`)}`);
        const hit = r?.tracks?.items?.find((t) => same(t.name, name) && t.artists?.some((x) => same(x.name, artist)));
        return hit && spImages(hit.album?.images);
      }],
      ['deezer', async ({ artist, name }) => {
        const r = await getJson(`https://api.deezer.com/search/track?limit=10&q=${encodeURIComponent(`artist:"${artist}" track:"${name}"`)}`);
        const hit = r.data?.find((t) => same(t.title, name) && same(t.artist?.name, artist));
        return hit?.album && deezerPic(hit.album.cover_medium, hit.album.cover_xl || hit.album.cover_big);
      }],
      ['itunes', async ({ artist, name }) => {
        const r = await getJson(`https://itunes.apple.com/search?entity=song&limit=10&term=${encodeURIComponent(`${artist} ${name}`)}`);
        const hit = r.results?.find((t) => same(t.trackName, name) && same(t.artistName, artist));
        return hit?.artworkUrl100 && { small: hit.artworkUrl100.replace('100x100', '300x300'), large: hit.artworkUrl100.replace('100x100', '1000x1000') };
      }],
    ],
  };

  // A few lookups at a time, so importing a big library doesn't hammer anyone's API.
  const inflight = new Map();
  let running = 0;
  const waiting = [];
  const slot = () => (running < 4 ? (running++, Promise.resolve()) : new Promise((r) => waiting.push(r)).then(() => { running++; }));
  const release = () => { running--; waiting.shift()?.(); };

  async function lookup(kind, q) {
    await slot();
    try {
      for (const [source, fn] of providers[kind]) {
        try {
          const found = await fn(q);
          if (found?.small) return { ...found, source };
        } catch (err) {
          // Provider down or rate-limited: try the next one.
          if (config.debugArtwork) console.warn(`[artwork] ${source}: ${err.message}`);
        }
      }
      return null;
    } finally { release(); }
  }

  /** Returns { small, large, source } or null. */
  async function resolve(kind, { artist, name, spotifyUri } = {}) {
    if (!providers[kind] || !artist || (kind !== 'artist' && !name)) return null;
    const key = kind === 'artist' ? normName(artist) || artist.toLowerCase() : `${normName(artist)}\u0000${normName(name) || name.toLowerCase()}`;
    const row = getRow.get(kind, key);
    if (row && now() - row.fetched_at < (row.small ? FOUND_TTL : MISS_TTL)) return row.small ? row : null;
    if (!enabled) return row?.small ? row : null;
    const id = `${kind}:${key}`;
    if (!inflight.has(id)) {
      inflight.set(id, lookup(kind, { artist, name, spotifyUri }).then((found) => {
        if (found || !row?.small) putRow.run(kind, key, found?.small || null, found?.large || null, found?.source || null, now());
        return found || (row?.small ? row : null);
      }).finally(() => inflight.delete(id)));
    }
    return inflight.get(id);
  }

  return { resolve, enabled };
}
