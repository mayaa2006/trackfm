import { api, html, fmt, dateStr, toast, userUrl, isLocal } from './ui.js';
import { state, navigate } from './main.js';

export async function importPage(ctx) {
  if (!state.me) return navigate('/login?next=/import', true);
  const { items } = await api('/imports');
  ctx.render(html`
    <h1>Import your Spotify history</h1>
    <div class="grid-2">
      <div>
        <section class="card">
          <h2>1 · Upload your data</h2>
          <form id="import-form">
            <label class="dropzone" id="drop">
              <input type="file" name="files" multiple accept=".json,.zip,application/json,application/zip">
              <div style="font-size:2rem">📦</div>
              <strong>Drop your Spotify .zip or JSON files here</strong>
              <div class="muted small">or ${isLocal() ? 'tap' : 'click'} to choose. You can pick the whole my_spotify_data.zip — only the streaming history files inside are read. TrackFM JSON backups can be imported here too.</div>
              <div id="chosen" class="small" style="margin-top:.6rem"></div>
            </label>
            <details style="margin:1rem 0">
              <summary>Import options</summary>
              <div style="margin-top:.8rem">
                <div class="field"><label>Skip plays shorter than (seconds)<input type="number" name="minSeconds" value="30" min="0" max="600"></label>
                  <div class="muted small">Last.fm only counts a play after 30 seconds. Spotify logs every play, even if you skipped after 1 second.</div></div>
                <div class="field"><label class="check"><input type="checkbox" name="skipSkipped"> Also skip plays Spotify marked as “skipped”</label></div>
                <div class="field"><label>Duplicate window (seconds)<input type="number" name="dedupeWindow" value="60" min="0" max="3600"></label>
                  <div class="muted small">If you already scrobbled a play some other way, a Spotify entry for the same track within this many seconds is treated as the same play. Re-uploading the same files never creates duplicates.</div></div>
              </div>
            </details>
            <div id="progress-wrap" class="hidden" style="margin-bottom:1rem"><div class="progress"><div id="progress"></div></div><div class="muted small" id="progress-text" style="margin-top:.3rem"></div></div>
            <button class="btn primary" id="import-btn" disabled>Import</button>
          </form>
          <div id="result"></div>
        </section>
        <section class="card" id="previous">${previousImports(items)}</section>
      </div>
      <div>
        <section class="card">
          <h2>How to get your Spotify data</h2>
          <ol class="steps">
            <li>Log in at <a href="https://www.spotify.com/account/privacy/" target="_blank" rel="noopener">spotify.com/account/privacy</a>.</li>
            <li>Under <strong>Download your data</strong>, tick <strong>Extended streaming history</strong>. It covers your whole account lifetime. You can also tick <em>Account data</em>, which arrives sooner but only covers the past year.</li>
            <li>Click <strong>Request data</strong> and confirm the email Spotify sends you.</li>
            <li>Spotify says it can take up to 30 days, but it's often quicker. When it's ready, you'll get an email with a download link. The link expires, so grab it soon.</li>
            <li>Upload the downloaded <code>.zip</code> here.</li>
          </ol>
          <h3>What gets imported</h3>
          <p class="muted small">Music plays from <code>Streaming_History_Audio_*.json</code> (extended) or <code>StreamingHistory_music_*.json</code> (account data). Podcasts, audiobooks and plays under the minimum length are skipped. Each scrobble is stamped with the time the track <em>started</em>.</p>
          <p class="muted small">Extended history includes album names, so your album charts fill in too. The account-data files don't include albums.</p>
        </section>
      </div>
    </div>`);

  const form = ctx.el.querySelector('#import-form');
  const input = form.querySelector('input[type=file]');
  const drop = ctx.el.querySelector('#drop');
  const btn = ctx.el.querySelector('#import-btn');
  let files = [];
  const setFiles = (list) => {
    files = [...list].filter((f) => /\.(json|zip)$/i.test(f.name));
    const mb = files.reduce((n, f) => n + f.size, 0) / 1048576;
    ctx.el.querySelector('#chosen').textContent = files.length ? `${files.length} file${files.length > 1 ? 's' : ''} selected (${mb.toFixed(1)} MB): ${files.map((f) => f.name).join(', ')}` : '';
    btn.disabled = !files.length;
  };
  input.onchange = () => setFiles(input.files);
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); setFiles(e.dataTransfer.files); };

  form.onsubmit = (e) => {
    e.preventDefault();
    if (!files.length) return;
    const fd = new FormData();
    for (const f of files) fd.append('files', f, f.name);
    fd.append('minSeconds', form.minSeconds.value);
    fd.append('dedupeWindow', form.dedupeWindow.value);
    fd.append('skipSkipped', form.skipSkipped.checked ? 'true' : 'false');
    btn.disabled = true;
    const wrap = ctx.el.querySelector('#progress-wrap');
    const bar = ctx.el.querySelector('#progress');
    const text = ctx.el.querySelector('#progress-text');
    wrap.classList.remove('hidden');
    if (isLocal()) return runLocalImport(ctx, fd, { btn, wrap, bar, text });
    // XHR rather than fetch, for upload progress.
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/import/spotify');
    xhr.upload.onprogress = (ev) => {
      if (!ev.lengthComputable) return;
      const pct = (ev.loaded / ev.total) * 100;
      bar.style.width = `${pct}%`;
      text.textContent = pct < 100 ? `Uploading… ${pct.toFixed(0)}%` : 'Processing your history… big exports can take a minute.';
    };
    xhr.onload = () => {
      const data = JSON.parse(xhr.responseText || '{}');
      wrap.classList.add('hidden');
      btn.disabled = false;
      if (xhr.status !== 200) { ctx.el.querySelector('#result').innerHTML = html`<p class="error">${data.error || 'Import failed.'}</p>`.toString(); return; }
      showResult(ctx, data);
      api('/imports').then((r) => { ctx.el.querySelector('#previous').innerHTML = previousImports(r.items).toString(); });
    };
    xhr.onerror = () => { wrap.classList.add('hidden'); btn.disabled = false; toast('Upload failed — check your connection.', true); };
    xhr.send(fd);
  };

  ctx.el.onclick = async (e) => {
    const undo = e.target.closest('[data-undo]');
    if (!undo) return;
    if (!confirm('Delete all scrobbles created by this import?')) return;
    await api(`/imports/${undo.dataset.undo}`, { method: 'DELETE' });
    toast('Import undone');
    importPage(ctx);
  };
}

/** Phone app: the import runs on the phone; progress comes from trackfm:import-progress events. */
async function runLocalImport(ctx, fd, { btn, wrap, bar, text }) {
  text.textContent = 'Reading your files…';
  bar.style.width = '2%';
  const onProgress = (e) => {
    const { done, total } = e.detail;
    bar.style.width = `${Math.max(2, (done / total) * 100)}%`;
    text.textContent = `Importing… ${fmt(done)} of ${fmt(total)} plays`;
  };
  window.addEventListener('trackfm:import-progress', onProgress);
  try {
    const data = await api('/import/spotify', { method: 'POST', body: fd });
    showResult(ctx, data);
    const r = await api('/imports');
    ctx.el.querySelector('#previous').innerHTML = previousImports(r.items).toString();
  } catch (err) {
    ctx.el.querySelector('#result').innerHTML = html`<p class="error">${err.message}</p>`.toString();
  } finally {
    window.removeEventListener('trackfm:import-progress', onProgress);
    wrap.classList.add('hidden');
    btn.disabled = false;
  }
}

function showResult(ctx, r) {
  const bad = r.files.filter((f) => f.error);
  ctx.el.querySelector('#result').innerHTML = html`<div class="card" style="margin:1rem 0 0;background:var(--panel-2)">
    <h3 class="success">✓ Imported ${fmt(r.imported)} scrobbles</h3>
    ${r.first_ts ? html`<p class="muted">From ${dateStr(r.first_ts)} to ${dateStr(r.last_ts)}.</p>` : ''}
    <table class="simple">
      <tr><td>Entries read</td><td class="right">${fmt(r.entries)}</td></tr>
      <tr><td>Skipped: too short / skipped</td><td class="right">${fmt(r.skipped_short)}</td></tr>
      <tr><td>Skipped: podcasts & audiobooks</td><td class="right">${fmt(r.skipped_podcast)}</td></tr>
      <tr><td>Skipped: already in your library</td><td class="right">${fmt(r.skipped_duplicate)}</td></tr>
      ${r.skipped_invalid ? html`<tr><td>Skipped: unreadable</td><td class="right">${fmt(r.skipped_invalid)}</td></tr>` : ''}
    </table>
    ${bad.length ? html`<p class="error small" style="margin-top:.8rem">Couldn't read: ${bad.map((f) => `${f.name} (${f.error})`).join(', ')}</p>` : ''}
    <div class="row" style="margin-top:1rem"><a class="btn primary" href="${userUrl(state.me.username, 'stats')}?period=overall">See your stats</a><a class="btn" href="${userUrl(state.me.username, 'library')}">Browse library</a></div>
  </div>`.toString();
}

function previousImports(items) {
  return html`<h2>Previous imports</h2>
          ${items.length ?html`<table class="simple"><thead><tr><th>Date</th><th>Covers</th><th class="right">Imported</th><th class="right">Skipped</th><th></th></tr></thead><tbody>
            ${items.map((i) => html`<tr>
              <td class="nowrap">${dateStr(i.created_at)}</td>
              <td class="small">${i.first_ts ? html`${dateStr(i.first_ts)} – ${dateStr(i.last_ts)}` : '—'}<div class="muted">${i.filenames.map((f) => f.name).join(', ')}</div></td>
              <td class="right">${fmt(i.imported)}</td>
              <td class="right muted small" title="too short / podcasts / duplicates / unreadable">${fmt(i.skipped_short + i.skipped_podcast + i.skipped_duplicate + i.skipped_invalid)}</td>
              <td class="right"><button class="btn small danger" data-undo="${i.id}" title="Delete the scrobbles this import created">Undo</button></td></tr>`)}
          </tbody></table>` : html`<p class="muted">No imports yet.</p>`}`;
}
