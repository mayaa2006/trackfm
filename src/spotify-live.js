// Optional: scrobble what users play on Spotify automatically, by polling the
// Spotify Web API "recently played" endpoint (it returns plays longer than ~30s).
// Needs SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET and a redirect URI of
// <PUBLIC_URL>/api/spotify/callback registered in the Spotify developer dashboard.
import { now, transaction } from './db.js';
import { randomToken } from './auth.js';
import { insertScrobble, setNowPlaying } from './scrobbles.js';

const ACCOUNTS = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com/v1';
const SCOPES = 'user-read-recently-played user-read-currently-playing';

export function createSpotifyLive(db, config, fetchImpl = globalThis.fetch) {
  const enabled = !!(config.spotifyClientId && config.spotifyClientSecret);
  const redirectUri = `${config.publicUrl}/api/spotify/callback`;
  const basic = () => 'Basic ' + Buffer.from(`${config.spotifyClientId}:${config.spotifyClientSecret}`).toString('base64');

  function authorizeUrl(userId) {
    const state = randomToken(16);
    db.prepare('DELETE FROM oauth_states WHERE created_at < ?').run(now() - 3600);
    db.prepare('INSERT INTO oauth_states (state, user_id, created_at) VALUES (?, ?, ?)').run(state, userId, now());
    const q = new URLSearchParams({ client_id: config.spotifyClientId, response_type: 'code', redirect_uri: redirectUri, scope: SCOPES, state });
    return `${ACCOUNTS}/authorize?${q}`;
  }

  async function tokenRequest(params) {
    const res = await fetchImpl(`${ACCOUNTS}/api/token`, {
      method: 'POST',
      headers: { Authorization: basic(), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error_description || body.error || `Spotify token request failed (${res.status})`);
    return body;
  }

  async function handleCallback(userId, query) {
    if (query.error) throw new Error(`Spotify said: ${query.error}`);
    const st = db.prepare('SELECT * FROM oauth_states WHERE state = ?').get(String(query.state || ''));
    if (!st || st.user_id !== userId) throw new Error('Login state did not match; please try again.');
    db.prepare('DELETE FROM oauth_states WHERE state = ?').run(st.state);
    const tok = await tokenRequest({ grant_type: 'authorization_code', code: String(query.code), redirect_uri: redirectUri });
    const me = await (await fetchImpl(`${API}/me`, { headers: { Authorization: `Bearer ${tok.access_token}` } })).json().catch(() => ({}));
    db.prepare(`INSERT INTO spotify_links (user_id, spotify_id, display_name, access_token, refresh_token, expires_at, last_played_ms, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET spotify_id = excluded.spotify_id, display_name = excluded.display_name,
        access_token = excluded.access_token, refresh_token = excluded.refresh_token, expires_at = excluded.expires_at, last_error = NULL`)
      .run(userId, me.id || null, me.display_name || me.id || null, tok.access_token, tok.refresh_token, now() + tok.expires_in - 60,
        Date.now() - 24 * 3600 * 1000, now());
    syncUser(userId).catch(() => {});
  }

  async function accessToken(link) {
    if (link.expires_at > now()) return link.access_token;
    const tok = await tokenRequest({ grant_type: 'refresh_token', refresh_token: link.refresh_token });
    db.prepare('UPDATE spotify_links SET access_token = ?, refresh_token = ?, expires_at = ? WHERE user_id = ?')
      .run(tok.access_token, tok.refresh_token || link.refresh_token, now() + tok.expires_in - 60, link.user_id);
    return tok.access_token;
  }

  /** Pull new plays for one user. Returns the number of scrobbles added. */
  async function syncUser(userId) {
    const link = db.prepare('SELECT * FROM spotify_links WHERE user_id = ?').get(userId);
    if (!link) return 0;
    try {
      const token = await accessToken(link);
      const res = await fetchImpl(`${API}/me/player/recently-played?limit=50&after=${link.last_played_ms}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error(`Spotify API returned ${res.status}`);
      const body = await res.json();
      let added = 0;
      let newest = link.last_played_ms;
      transaction(db, () => {
        for (const item of body.items || []) {
          const t = item.track;
          if (!t || t.type !== 'track') continue;
          const playedMs = Date.parse(item.played_at);
          newest = Math.max(newest, playedMs);
          // played_at is when the track finished; scrobbles are stamped with the start time.
          const r = insertScrobble(db, userId, {
            artist: t.artists?.[0]?.name, track: t.name, album: t.album?.name,
            ts: Math.floor((playedMs - (t.duration_ms || 0)) / 1000),
            durationMs: t.duration_ms, spotifyUri: t.uri, source: 'spotify-live',
          }, { dedupeWindow: 60 });
          if (r === 'inserted') added++;
        }
        db.prepare('UPDATE spotify_links SET last_played_ms = ?, last_error = NULL WHERE user_id = ?').run(newest, userId);
      });

      const cur = await fetchImpl(`${API}/me/player/currently-playing`, { headers: { Authorization: `Bearer ${token}` } });
      if (cur.status === 200) {
        const c = await cur.json();
        if (c.is_playing && c.item?.type === 'track') {
          setNowPlaying(db, userId, { artist: c.item.artists?.[0]?.name, track: c.item.name, album: c.item.album?.name, durationMs: c.item.duration_ms });
        }
      }
      return added;
    } catch (err) {
      db.prepare('UPDATE spotify_links SET last_error = ? WHERE user_id = ?').run(String(err.message).slice(0, 300), userId);
      throw err;
    }
  }

  let timer = null;
  function start(intervalMs = 3 * 60 * 1000) {
    if (!enabled || timer) return;
    const tick = async () => {
      for (const { user_id } of db.prepare('SELECT user_id FROM spotify_links').all()) {
        await syncUser(user_id).catch((e) => console.warn(`[spotify] sync failed for user ${user_id}: ${e.message}`));
      }
    };
    timer = setInterval(tick, intervalMs);
    timer.unref();
    tick();
  }
  const stop = () => { clearInterval(timer); timer = null; };

  return { enabled, authorizeUrl, handleCallback, syncUser, start, stop };
}
