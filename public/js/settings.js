import { api, html, toast, dateStr, ago } from './ui.js';
import { state, navigate, refreshMe } from './main.js';

export async function settingsPage(ctx) {
  if (!state.me) return navigate('/login?next=/settings', true);
  await refreshMe();
  const origin = location.origin;
  const me = state.me;
  const sp = state.spotify;
  const flash = ctx.query.get('spotify');
  ctx.render(html`
    <h1>Settings</h1>
    ${flash === 'connected' ? html`<p class="success">Spotify connected. New plays will appear within a few minutes.</p>` : ''}
    ${flash === 'error' ? html`<p class="error">Couldn't connect Spotify: ${ctx.query.get('message') || 'unknown error'}</p>` : ''}
    <div class="grid-2-even">
      <div>
        <section class="card">
          <h2>Profile</h2>
          <form id="profile-form">
            <div class="field"><label>About you<textarea name="bio" maxlength="1000" placeholder="A few words for your profile">${me.bio}</textarea></label></div>
            <div class="field"><label class="check"><input type="checkbox" name="isPrivate" ${me.isPrivate ? 'checked' : ''}> Private profile: only you can see your listening</label></div>
            <button class="btn primary">Save profile</button>
          </form>
        </section>

        <section class="card" id="scrobbling">
          <h2>Scrobble new plays automatically</h2>

          <h3>Spotify</h3>
          ${state.config.spotifyLive
            ? sp ? html`<p>Connected as <strong>${sp.displayName || 'your Spotify account'}</strong> since ${dateStr(sp.connectedAt)}. New plays are synced every few minutes${sp.lastPlayedMs ? html` (last play seen ${ago(Math.floor(sp.lastPlayedMs / 1000))})` : ''}.</p>
                ${sp.lastError ? html`<p class="error small">Last sync error: ${sp.lastError}</p>` : ''}
                <div class="row"><button class="btn" id="sp-sync">Sync now</button><button class="btn danger" id="sp-disconnect">Disconnect</button></div>`
              : html`<p class="muted">Let TrackFM read what you play on Spotify and scrobble it for you.</p><a class="btn primary" href="/api/spotify/connect">Connect Spotify</a>`
            : html`<p class="muted small">Live Spotify syncing isn't set up on this server. The admin needs to add Spotify API keys (see the README). In the meantime, the browser extension below works with the Spotify web player.</p>`}

          <h3 style="margin-top:1.4rem">Your scrobble token</h3>
          <div class="secret"><input type="password" readonly value="${state.apiToken}" id="token" aria-label="Scrobble token"><button class="btn small" id="show-token">Show</button><button class="btn small" id="copy-token">Copy</button></div>
          <p class="muted small" style="margin-top:.4rem">Treat this like a password. <button class="icon-btn small" id="regen-token" style="text-decoration:underline">Generate a new one</button> (this disconnects every scrobbler app).</p>

          <h3 style="margin-top:1.4rem">Browser: Web Scrobbler extension</h3>
          <p class="muted small">Scrobbles from Spotify Web, YouTube, SoundCloud, Bandcamp and hundreds of other sites.</p>
          <ol class="steps small">
            <li>Install <a href="https://web-scrobbler.com/" target="_blank" rel="noopener">Web Scrobbler</a>.</li>
            <li>Open its settings, go to <em>Accounts</em>, and add a custom <strong>ListenBrainz</strong> account.</li>
            <li>API URL: <code>${origin}/1/submit-listens</code></li>
            <li>User token: your scrobble token above.</li>
          </ol>

          <h3 style="margin-top:1.4rem">Apps with ListenBrainz support</h3>
          <p class="muted small">Navidrome, Jellyfin, multi-scrobbler, Finale, Pano Scrobbler, and others: use the API root <code>${origin}/1/</code> (some apps want <code>${origin}</code>) and your scrobble token.</p>

          <h3 style="margin-top:1.4rem">Apps with Last.fm-compatible servers</h3>
          <p class="muted small">For apps that let you set a custom Last.fm / GNU FM / Libre.fm API URL: use <code>${origin}/2.0/</code> and log in with your TrackFM username and password. Apps that open a browser to authorise will send you to a TrackFM page to approve them.</p>
        </section>
      </div>
      <div>
        <section class="card">
          <h2>Your data</h2>
          <p class="muted">Download every scrobble you've ever made.</p>
          <div class="row"><a class="btn" href="/api/export?format=csv" download>Export CSV</a><a class="btn" href="/api/export?format=json" download>Export JSON</a><a class="btn" href="/import">Import Spotify data</a></div>
        </section>
        <section class="card">
          <h2>Change password</h2>
          <form id="pw-form">
            <div class="field"><label>Current password<input type="password" name="current" autocomplete="current-password" required></label></div>
            <div class="field"><label>New password<input type="password" name="next" autocomplete="new-password" minlength="8" required></label></div>
            <button class="btn">Change password</button>
          </form>
        </section>
        <section class="card">
          <h2>Account</h2>
          <div class="row"><button class="btn" id="logout">Log out</button>${window.TrackFMApp ? html`<button class="btn" id="change-server">Change server</button>` : ''}</div>
          <h3 style="margin-top:1.4rem" class="error">Danger zone</h3>
          <div class="row"><button class="btn danger" id="clear-history">Delete all scrobbles</button><button class="btn danger" id="delete-account">Delete account</button></div>
        </section>
      </div>
    </div>`);

  const $ = (s) => ctx.el.querySelector(s);
  $('#profile-form').onsubmit = async (e) => {
    e.preventDefault();
    await api('/me', { method: 'PATCH', body: { bio: e.target.bio.value, isPrivate: e.target.isPrivate.checked } });
    await refreshMe();
    toast('Profile saved');
  };
  $('#pw-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/me/password', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
      e.target.reset();
      toast('Password changed');
    } catch (err) { toast(err.message, true); }
  };
  $('#show-token').onclick = () => { const t = $('#token'); t.type = t.type === 'password' ? 'text' : 'password'; };
  $('#copy-token').onclick = async () => { await navigator.clipboard.writeText(state.apiToken); toast('Token copied'); };
  $('#regen-token').onclick = async () => {
    if (!confirm('Generate a new token? Every connected scrobbler will need the new one.')) return;
    await api('/me/token', { method: 'POST' });
    settingsPage(ctx);
  };
  if ($('#change-server')) $('#change-server').onclick = () => window.TrackFMApp.changeServer();
  $('#logout').onclick = async () => { await api('/logout', { method: 'POST' }); await refreshMe(); navigate('/'); };
  const withPassword = (question, path, after) => async () => {
    const password = prompt(`${question}\n\nThis cannot be undone. Enter your password to confirm:`);
    if (!password) return;
    try { await api(path, { method: 'POST', body: { password } }); after(); } catch (err) { toast(err.message, true); }
  };
  $('#clear-history').onclick = withPassword('Delete ALL of your scrobbles?', '/me/clear-history', () => toast('All scrobbles deleted'));
  $('#delete-account').onclick = withPassword('Delete your account and all of your data?', '/me/delete', async () => { await refreshMe(); navigate('/'); });
  if ($('#sp-sync')) $('#sp-sync').onclick = async () => {
    try { const r = await api('/spotify/sync', { method: 'POST' }); toast(`${r.added} new scrobble${r.added === 1 ? '' : 's'} from Spotify`); } catch (err) { toast(err.message, true); }
  };
  if ($('#sp-disconnect')) $('#sp-disconnect').onclick = async () => { await api('/spotify', { method: 'DELETE' }); settingsPage(ctx); };
}

export async function authorizePage(ctx) {
  const token = ctx.query.get('token') || '';
  if (!state.me) return navigate(`/login?next=${encodeURIComponent('/authorize?token=' + token)}`, true);
  ctx.render(html`<div class="card" style="max-width:460px;margin:3rem auto;text-align:center">
    <h1>Connect a scrobbler?</h1>
    <p>A scrobbler app wants to add plays to your account, <strong>${state.me.username}</strong>.</p>
    <p class="muted small">Only allow this if you just started connecting an app.</p>
    <div class="row" style="justify-content:center"><a class="btn" href="/">Cancel</a><button class="btn primary" id="approve">Allow</button></div>
    <p id="msg"></p></div>`);
  ctx.el.querySelector('#approve').onclick = async () => {
    try {
      await api('/auth/approve', { method: 'POST', body: { token } });
      ctx.el.querySelector('#msg').innerHTML = html`<span class="success">Done. Go back to your app to finish connecting.</span>`.toString();
    } catch (err) { ctx.el.querySelector('#msg').innerHTML = html`<span class="error">${err.message}</span>`.toString(); }
  };
}
