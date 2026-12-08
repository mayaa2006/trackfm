// Pages that only exist in the Android app, where everything lives on the phone.
import { api, html, toast, fmt, userUrl } from './ui.js';
import { state, navigate, refreshMe } from './main.js';
import { phoneStatus } from './pages.js';

const native = () => window.TrackFMNative;

/** First run: pick a name. */
export async function localSetupPage(ctx) {
  ctx.render(html`<div class="card" style="max-width:440px;margin:2rem auto">
    <div class="brand-mark" style="width:3rem;height:3rem;font-size:1.2rem;margin-bottom:1rem">▶</div>
    <h1>Welcome to TrackFM</h1>
    <p class="muted">Your listening history, charts and stats, kept privately on this phone.</p>
    <form id="setup-form">
      <div class="field"><label for="name">What should we call you?</label>
        <input id="name" name="username" type="text" autocomplete="nickname" autocapitalize="off" required minlength="2" maxlength="30" pattern="[A-Za-z0-9_\\-]+" placeholder="e.g. maya">
        <div class="muted small" style="margin-top:.3rem">Letters, numbers, _ and -.</div></div>
      <p class="error" id="setup-error"></p>
      <button class="btn primary">Get started</button>
    </form></div>`);
  ctx.el.querySelector('#setup-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/local/setup', { method: 'POST', body: { username: e.target.username.value } });
      await refreshMe();
      navigate('/', true);
    } catch (err) {
      ctx.el.querySelector('#setup-error').textContent = err.message;
    }
  };
}

export async function localSettingsPage(ctx) {
  await refreshMe();
  const me = state.me;
  const st = phoneStatus();
  const version = (() => { try { return native().appVersion(); } catch { return ''; } })();
  ctx.render(html`
    <h1>Settings</h1>
    <div class="grid-2-even">
      <div>
        <section class="card" id="scrobbling">
          <h2>Phone scrobbling</h2>
          ${st.granted
            ? html`<p><span class="success">● On.</span> TrackFM records what music apps on this phone play, even when TrackFM is closed.</p>`
            : html`<p>TrackFM can record what you play in Spotify, YouTube Music and other music apps on this phone, automatically.</p>
              <p class="muted small">Android calls this <strong>notification access</strong>. TrackFM only uses it to read what's playing, the same way the lock screen shows the current song. Nothing leaves your phone.</p>`}
          <div class="row"><button class="btn ${st.granted ? '' : 'primary'}" id="grant">${st.granted ? 'Android access settings' : 'Turn on'}</button></div>
          ${!st.granted && st.sdk >= 33 ? html`<p class="muted small" style="margin-top:.8rem">If the switch is greyed out ("Restricted setting"): Android blocks it for apps installed outside the Play Store. Open <strong>App info</strong>, tap <strong>⋮</strong> in the top corner, choose <strong>Allow restricted settings</strong>, then tap Turn on again.</p>
            <div class="row"><button class="btn" id="app-info">App info</button></div>` : ''}

          <h3 style="margin-top:1.4rem">Apps to scrobble</h3>
          ${st.apps.length
            ? html`<ul class="list">${st.apps.map((a) => html`<li><label class="check" style="flex:1;margin:0">
                <input type="checkbox" data-pkg="${a.package}" ${a.enabled ? 'checked' : ''}> <span class="main"><span class="title">${a.label}</span><span class="sub" style="display:block">${a.package}</span></span></label></li>`)}</ul>`
            : html`<p class="muted small">Apps appear here once they play something. Music apps like Spotify, YouTube Music, Apple Music, Deezer, Tidal and Poweramp are on by default; others (podcasts, video) are off until you switch them on.</p>`}
          <p class="muted small" style="margin-top:.8rem">A song counts once you've played half of it, or 4 minutes, whichever comes first. Songs under 30 seconds don't count.</p>
        </section>
        <section class="card">
          <h2>Profile</h2>
          <form id="profile-form">
            <div class="field"><label>Name<input name="username" type="text" value="${me.username}" required minlength="2" maxlength="30" pattern="[A-Za-z0-9_\\-]+"></label></div>
            <div class="field"><label>About you<textarea name="bio" maxlength="1000" placeholder="A few words for your profile">${me.bio}</textarea></label></div>
            <button class="btn primary">Save</button>
          </form>
        </section>
      </div>
      <div>
        <section class="card">
          <h2>Your data</h2>
          <p class="muted">Everything is stored only on this phone. <strong>Uninstalling the app deletes it</strong>, so export a backup now and then. A JSON export can be imported again on the Import page.</p>
          <div class="row"><button class="btn" data-export="json">Back up (JSON)</button><button class="btn" data-export="csv">Export CSV</button><a class="btn" href="/import">Import</a></div>
        </section>
        <section class="card">
          <h2 class="error">Danger zone</h2>
          <button class="btn danger" id="clear-history">Delete all scrobbles</button>
        </section>
        <p class="muted small">TrackFM ${version}</p>
      </div>
    </div>`);

  const $ = (s) => ctx.el.querySelector(s);
  $('#grant').onclick = () => native().openScrobblerSettings();
  if ($('#app-info')) $('#app-info').onclick = () => native().openAppInfo();
  ctx.el.onchange = (e) => {
    const pkg = e.target.dataset?.pkg;
    if (!pkg) return;
    native().setAppEnabled(pkg, e.target.checked);
    toast(`${e.target.checked ? 'Scrobbling' : 'Not scrobbling'} ${e.target.closest('label').querySelector('.title').textContent}`);
  };
  $('#profile-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      if (e.target.username.value !== me.username) await api('/local/rename', { method: 'POST', body: { username: e.target.username.value } });
      await api('/me', { method: 'PATCH', body: { bio: e.target.bio.value } });
      await refreshMe();
      toast('Saved');
    } catch (err) { toast(err.message, true); }
  };
  ctx.el.onclick = async (e) => {
    const exp = e.target.closest('[data-export]');
    if (exp) {
      const fmtName = exp.dataset.export;
      exp.disabled = true;
      try {
        const r = await window.TrackFMLocal.api(`/export?format=${fmtName}`);
        const name = /filename="([^"]+)"/.exec(r.headers['content-disposition'] || '')?.[1] || `trackfm.${fmtName}`;
        const text = typeof r.data === 'string' ? r.data : JSON.stringify(r.data);
        const out = JSON.parse(native().saveFile(name, fmtName === 'csv' ? 'text/csv' : 'application/json', text));
        if (out.error) throw new Error(out.error);
        toast(`Saved ${name} to Downloads (${fmt(Math.round(text.length / 1024))} KB)`);
      } catch (err) { toast(err.message, true); } finally { exp.disabled = false; }
    }
    if (e.target.closest('#clear-history')) {
      if (!confirm('Delete ALL of your scrobbles from this phone?')) return;
      if (!confirm('Really? This cannot be undone unless you have a backup.')) return;
      await api('/local/clear-history', { method: 'POST' });
      toast('All scrobbles deleted');
    }
  };
}

