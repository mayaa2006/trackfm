import {
  isLocal, artistArt, albumArt, trackArt,
  api, html, raw, fmt, ago, dateStr, timeStr, dayKey, duration, tzOffset, art, toast,
  userUrl, artistUrl, trackUrl, albumUrl, tagUrl, periodSelect, periodLabel, pager,
} from './ui.js';
import { barChart, timeline } from './charts.js';
import { state, navigate, refreshMe } from './main.js';

/* =================== shared components =================== */

const loveBtn = (artist, track, loved) => html`<button class="icon-btn ${loved ? 'loved' : ''}" title="${loved ? 'Unlove' : 'Love'}"
  data-love="${loved ? '0' : '1'}" data-artist="${artist}" data-track="${track}" aria-label="${loved ? 'Unlove' : 'Love'} ${track}">${loved ? '♥' : '♡'}</button>`;

function nowPlayingRow(np, who) {
  if (!np) return '';
  return html`<li class="now">
    ${np.album ? albumArt(np.artist, np.album) : trackArt(np.artist, np.track)}
    <div class="main"><div class="title"><a href="${trackUrl(np.artist, np.track)}">${np.track}</a></div>
      <div class="sub"><a href="${artistUrl(np.artist)}">${np.artist}</a>${np.album ? html` · ${np.album}` : ''}</div></div>
    <span class="meta"><span class="eq"><i></i><i></i><i></i></span>${who ? `${who} is ` : ''}scrobbling now</span>
  </li>`;
}

function scrobbleRow(s, { isMe, showDate = false } = {}) {
  return html`<li>
    ${s.album ? albumArt(s.artist, s.album) : trackArt(s.artist, s.track)}
    <div class="main"><div class="title"><a href="${trackUrl(s.artist, s.track)}">${s.track}</a></div>
      <div class="sub"><a href="${artistUrl(s.artist)}">${s.artist}</a>${s.album ? html` · <a href="${albumUrl(s.artist, s.album)}">${s.album}</a>` : ''}</div></div>
    ${state.me ? loveBtn(s.artist, s.track, s.loved) : ''}
    <span class="meta" title="${new Date(s.ts * 1000).toLocaleString()}${s.source ? ` · via ${s.source}` : ''}">${showDate ? `${timeStr(s.ts)}` : ago(s.ts)}</span>
    ${isMe ? html`<button class="icon-btn" title="Edit" data-edit="${s.id}" data-artist="${s.artist}" data-track="${s.track}" data-album="${s.album || ''}" aria-label="Edit scrobble">✎</button>
      <button class="icon-btn" title="Delete scrobble" data-delete="${s.id}" aria-label="Delete scrobble">✕</button>` : ''}
  </li>`;
}

function rankedList(items, kind, { offset = 0, user } = {}) {
  if (!items.length) return html`<p class="muted">Nothing scrobbled in this period.</p>`;
  const max = items[0].plays;
  return html`<ol class="list">${items.map((it, i) => {
    const href = kind === 'artists' ? artistUrl(it.name) : kind === 'albums' ? albumUrl(it.artist, it.name) : trackUrl(it.artist, it.name);
    return html`<li class="bar-row">
      <span class="barfill" style="width:${(it.plays / max) * 100}%"></span>
      <span class="rank">${offset + i + 1}</span>
      ${kind === 'artists' ? artistArt(it.name) : kind === 'albums' ? albumArt(it.artist, it.name) : trackArt(it.artist, it.name)}
      <div class="main"><div class="title"><a href="${href}">${it.name}</a></div>
        ${it.artist ? html`<div class="sub"><a href="${artistUrl(it.artist)}">${it.artist}</a></div>` : ''}</div>
      <span class="meta">${fmt(it.plays)} ${it.plays === 1 ? 'scrobble' : 'scrobbles'}${!user && it.listeners ? html` · ${fmt(it.listeners)} ${it.listeners === 1 ? 'listener' : 'listeners'}` : ''}</span>
    </li>`;
  })}</ol>`;
}

function coverGrid(items, kind) {
  if (!items.length) return html`<p class="muted">Nothing scrobbled in this period.</p>`;
  return html`<div class="cover-grid">${items.map((it) => {
    const href = kind === 'artists' ? artistUrl(it.name) : albumUrl(it.artist, it.name);
    return html`<a class="cover" href="${href}">${kind === 'artists' ? artistArt(it.name, { round: false }) : albumArt(it.artist, it.name)}
      <div class="caption"><div class="title">${it.name}</div><div class="sub">${it.artist ? `${it.artist} · ` : ''}${fmt(it.plays)} plays</div></div></a>`;
  })}</div>`;
}

function groupByDay(items, opts) {
  let last = '';
  return items.map((s) => {
    const k = dayKey(s.ts);
    const sep = k !== last ? html`<li class="date-sep">${k}</li>` : '';
    last = k;
    return html`${sep}${scrobbleRow(s, { ...opts, showDate: true })}`;
  });
}

/** Delegated handlers for love / delete / edit buttons. `refresh` re-renders the page. */
function bindRowActions(ctx, refresh) {
  ctx.el.onclick = async (e) => {
    const love = e.target.closest('[data-love]');
    const del = e.target.closest('[data-delete]');
    const edit = e.target.closest('[data-edit]');
    const pg = e.target.closest('[data-page]');
    try {
      if (love) {
        const loved = love.dataset.love === '1';
        await api('/love', { method: 'POST', body: { artist: love.dataset.artist, track: love.dataset.track, loved } });
        // Update every button for this track in place
        document.querySelectorAll('[data-love]').forEach((b) => {
          if (b.dataset.artist === love.dataset.artist && b.dataset.track === love.dataset.track) {
            b.dataset.love = loved ? '0' : '1';
            b.textContent = loved ? '♥' : '♡';
            b.classList.toggle('loved', loved);
          }
        });
      } else if (del) {
        if (!confirm('Delete this scrobble?')) return;
        await api(`/scrobbles/${del.dataset.delete}`, { method: 'DELETE' });
        toast('Scrobble deleted');
        refresh();
      } else if (edit) {
        const d = edit.dataset;
        const result = await editDialog({ artist: d.artist, track: d.track, album: d.album });
        if (!result) return;
        await api(`/scrobbles/${d.edit}`, { method: 'PATCH', body: result });
        toast('Scrobble updated');
        refresh();
      } else if (pg && !pg.disabled && ctx.onPage) {
        ctx.onPage(Number(pg.dataset.page));
      }
    } catch (err) { toast(err.message, true); }
  };
}

function editDialog(values) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.innerHTML = html`<form method="dialog">
      <h2>Edit scrobble</h2>
      <div class="field"><label>Artist<input name="artist" type="text" required value="${values.artist}"></label></div>
      <div class="field"><label>Track<input name="track" type="text" required value="${values.track}"></label></div>
      <div class="field"><label>Album<input name="album" type="text" value="${values.album}"></label></div>
      <div class="row"><span class="spacer"></span><button class="btn" value="cancel" formnovalidate>Cancel</button><button class="btn primary" value="ok">Save</button></div>
    </form>`.toString();
    document.body.append(dlg);
    dlg.addEventListener('close', () => {
      const fd = new FormData(dlg.querySelector('form'));
      resolve(dlg.returnValue === 'ok' ? Object.fromEntries(fd) : null);
      dlg.remove();
    });
    dlg.showModal();
  });
}

const statMetric = (label, value) => html`<div class="metric"><div class="label">${label}</div><div class="value">${value}</div></div>`;

/* =================== home =================== */

export async function homePage(ctx) {
  if (!state.me) return landing(ctx);
  const me = state.me.username;
  const [recent, week, albums, feed] = await Promise.all([
    api(`/users/${encodeURIComponent(me)}/recent?limit=12`),
    api(`/users/${encodeURIComponent(me)}/top/artists?period=7day&limit=10`),
    api(`/users/${encodeURIComponent(me)}/top/albums?period=1month&limit=6`),
    api('/feed'),
  ]);
  const empty = recent.total === 0 && !recent.nowPlaying;
  ctx.render(html`
    ${empty ? html`<div class="card">
      <h2>Welcome to TrackFM, ${me}!</h2>
      <p>Your library is empty. Two ways to fill it:</p>
      <div class="feature-list" style="margin:0">
        <div class="card"><h3>Import your Spotify history</h3><p class="muted">Bring in every play from your Spotify data export — years of listening, in one go.</p><a class="btn primary" href="/import">Import Spotify data</a></div>
        <div class="card"><h3>Start scrobbling</h3><p class="muted">${isLocal() ? 'Let TrackFM record what you play in Spotify, YouTube Music and other apps on this phone.' : 'Connect a scrobbler app or Spotify so new plays are recorded automatically.'}</p><a class="btn" href="/settings#scrobbling">Set up scrobbling</a></div>
      </div>
    </div>` : ''}
    <div class="grid-2">
      <div>
        <section class="card">
          <div class="card-head"><h2>Recent tracks</h2><span class="row"><a class="btn small" href="/scrobble">+ Scrobble</a><a class="small muted" href="${userUrl(me, 'library')}">See all →</a></span></div>
          <ul class="list">${nowPlayingRow(recent.nowPlaying)}${recent.items.map((s) => scrobbleRow(s, { isMe: true }))}</ul>
          ${recent.items.length === 0 && !recent.nowPlaying ? html`<p class="muted">No scrobbles yet.</p>` : ''}
        </section>
        <section class="card">
          <div class="card-head"><h2>Top albums · last 30 days</h2><a class="small muted" href="${userUrl(me, 'albums')}?period=1month">More →</a></div>
          ${coverGrid(albums.items, 'albums')}
        </section>
      </div>
      <div>
        <section class="card">
          <div class="card-head"><h2>This week's artists</h2><a class="small muted" href="${userUrl(me, 'artists')}">More →</a></div>
          ${rankedList(week.items, 'artists', { user: true })}
        </section>
        ${isLocal() ? phoneScrobblingCard() : feedCard(feed)}
      </div>
    </div>`);
  bindRowActions(ctx, () => homePage(ctx));
}

function feedCard(feed) {
  return html`<section class="card">
          <h2>People you follow</h2>
          ${feed.items.length ? html`<ul class="list">${feed.items.map((f) => html`<li>
            ${art(f.username, { round: true })}
            <div class="main"><div class="title"><a href="${userUrl(f.username)}">${f.username}</a></div>
              <div class="sub">${f.nowPlaying ? html`<span class="eq"><i></i><i></i><i></i></span>${f.nowPlaying.track} — ${f.nowPlaying.artist}`
                : f.latest ? html`${f.latest.track} — ${f.latest.artist} · ${ago(f.latest.ts)}` : 'No scrobbles yet'}</div></div>
          </li>`)}</ul>` : html`<p class="muted">You're not following anyone yet. Find people on the <a href="/charts">charts</a> page.</p>`}
        </section>`;
}

/** Phone app: whether TrackFM is recording plays from other apps on this phone. */
function phoneScrobblingCard() {
  const st = phoneStatus();
  return html`<section class="card"><h2>Phone scrobbling</h2>
    ${st.granted
      ? html`<p><span class="success">● On.</span> <span class="muted">Recording plays from ${st.enabledApps.length ? st.enabledApps.join(', ') : 'your music apps'}.</span></p>`
      : html`<p class="muted">Off. Give TrackFM access to see what's playing, and it will scrobble Spotify, YouTube Music and other music apps automatically.</p>`}
    <a class="btn small" href="/settings#scrobbling">${st.granted ? 'Choose apps' : 'Turn on'}</a></section>`;
}

export function phoneStatus() {
  try {
    const s = JSON.parse(window.TrackFMNative.scrobblerStatus());
    return { granted: !!s.granted, sdk: s.sdk || 0, apps: s.apps || [], enabledApps: (s.apps || []).filter((a) => a.enabled).map((a) => a.label) };
  } catch {
    return { granted: false, apps: [], enabledApps: [] };
  }
}

async function landing(ctx) {
  const charts = await api('/charts?period=7day').catch(() => ({ artists: [] }));
  ctx.render(html`
    <section class="hero">
      <h1>Every song you've ever played, in one place.</h1>
      <p>TrackFM records what you listen to and turns it into charts, stats and recommendations. Bring your past with you: import your complete Spotify streaming history, then keep scrobbling from any player.</p>
      <div class="row"><a class="btn primary" href="/register">Create an account</a><a class="btn" href="/login">Log in</a></div>
    </section>
    <div class="feature-list">
      <div class="card"><h3>📦 Spotify history import</h3><p class="muted">Upload the data export Spotify emails you — even the whole .zip — and get years of plays back.</p></div>
      <div class="card"><h3>🎧 Scrobble from anywhere</h3><p class="muted">Works with Last.fm- and ListenBrainz-compatible scrobblers, plus live Spotify sync.</p></div>
      <div class="card"><h3>📊 Charts & stats</h3><p class="muted">Top artists, albums and tracks for any period, listening clock, year-by-year history.</p></div>
      <div class="card"><h3>👥 Friends & taste</h3><p class="muted">Follow people, see what they're playing, and compare your musical compatibility.</p></div>
    </div>
    ${charts.artists?.length ? html`<section class="card"><h2>Trending this week</h2>${rankedList(charts.artists.slice(0, 10), 'artists')}</section>` : ''}`);
}

/* =================== auth =================== */

export async function authPage(ctx, mode) {
  if (state.me) return navigate('/', true);
  const isLogin = mode === 'login';
  ctx.render(html`<div class="card" style="max-width:420px;margin:3rem auto">
    <h1>${isLogin ? 'Log in' : 'Create your account'}</h1>
    ${!isLogin && state.config.allowSignups === false ? html`<p class="muted">Sign-ups may be closed on this server.</p>` : ''}
    <form id="auth-form">
      <div class="field"><label for="u">Username</label><input id="u" name="username" type="text" autocomplete="username" required autofocus></div>
      <div class="field"><label for="p">Password</label><input id="p" name="password" type="password" autocomplete="${isLogin ? 'current-password' : 'new-password'}" minlength="${isLogin ? 1 : 8}" required></div>
      <p class="error" id="auth-error"></p>
      <button class="btn primary" type="submit">${isLogin ? 'Log in' : 'Sign up'}</button>
      <p class="muted small" style="margin-top:1rem">${isLogin ? html`New here? <a href="/register">Create an account</a>` : html`Already have an account? <a href="/login">Log in</a>`}</p>
    </form></div>`);
  ctx.el.querySelector('#auth-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api(isLogin ? '/login' : '/register', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
      await refreshMe();
      const next = ctx.query.get('next');
      navigate(next && next.startsWith('/') && !next.startsWith('//') ? next : isLogin ? '/' : '/import', true);
    } catch (err) {
      ctx.el.querySelector('#auth-error').textContent = err.message;
    }
  };
}

/* =================== user profile =================== */

const USER_TABS = [['', 'Overview'], ['library', 'Library'], ['artists', 'Artists'], ['albums', 'Albums'], ['tracks', 'Tracks'], ['loved', 'Loved'], ['stats', 'Stats'], ['following', 'Following'], ['followers', 'Followers']];

export async function userPage(ctx) {
  const [name, tab = ''] = ctx.params;
  const enc = encodeURIComponent(name);
  const profile = await api(`/users/${enc}`);
  const u = profile.user;
  const head = html`
    <div class="profile-head">
      ${art(u.username, { round: true })}
      <div>
        <h1>${u.username}</h1>
        <div class="muted">Scrobbling since ${dateStr(Math.min(u.createdAt, profile.totals.firstTs || Infinity))}${u.isPrivate ? ' · 🔒 private profile' : ''}</div>
        ${u.bio ? html`<p style="margin:.5rem 0 0;max-width:60ch">${u.bio}</p>` : ''}
        <div class="metrics">
          ${statMetric('Scrobbles', fmt(profile.totals.scrobbles))}
          ${statMetric('Artists', fmt(profile.totals.artists))}
          ${statMetric('Loved tracks', fmt(profile.loved))}
          ${statMetric('Followers', fmt(profile.followers))}
        </div>
      </div>
      <span class="spacer"></span>
      <div class="stack" style="text-align:right">
        ${profile.isMe ? html`<a class="btn" href="/settings">Edit profile</a>`
          : state.me ? html`<button class="btn ${profile.isFollowing ? '' : 'primary'}" id="follow-btn">${profile.isFollowing ? 'Following ✓' : 'Follow'}</button>` : ''}
        ${profile.compatibility ? html`<div class="small"><span class="muted">Your compatibility:</span> <strong>${profile.compatibility.label}</strong> (${profile.compatibility.score}%)
          ${profile.compatibility.sharedArtists.length ? html`<div class="muted small" style="max-width:280px">You both like ${profile.compatibility.sharedArtists.slice(0, 3).join(', ')}${profile.compatibility.sharedCount > 3 ? ` and ${fmt(profile.compatibility.sharedCount - 3)} more` : ''}</div>` : ''}</div>` : ''}
      </div>
    </div>
    <nav class="tabs">${USER_TABS.filter(([t]) => !(isLocal() && (t === 'following' || t === 'followers'))).map(([t, label]) => html`<a href="${userUrl(u.username, t)}" class="${t === tab ? 'active' : ''}">${label}</a>`)}</nav>`;

  const bindFollow = () => {
    const b = ctx.el.querySelector('#follow-btn');
    if (b) b.onclick = async () => {
      await api(`/users/${enc}/follow`, { method: profile.isFollowing ? 'DELETE' : 'POST' });
      userPage(ctx);
    };
  };

  const body = { '': userOverview, library: userLibrary, artists: userTop, albums: userTop, tracks: userTop, loved: userLoved, stats: userStats, following: userPeople, followers: userPeople }[tab];
  if (!body) throw Object.assign(new Error('No such page.'), { status: 404 });
  await body(ctx, { u, profile, head, tab, enc, bindFollow });
}

async function userOverview(ctx, { u, profile, head, enc, bindFollow }) {
  const period = ctx.query.get('period') || '7day';
  const [recent, artists, albums, tracks] = await Promise.all([
    api(`/users/${enc}/recent?limit=10`),
    api(`/users/${enc}/top/artists?period=${period}&limit=10`),
    api(`/users/${enc}/top/albums?period=${period}&limit=6`),
    api(`/users/${enc}/top/tracks?period=${period}&limit=10`),
  ]);
  ctx.render(html`${head}
    <div class="grid-2">
      <div>
        <section class="card"><div class="card-head"><h2>Recent tracks</h2><a class="small muted" href="${userUrl(u.username, 'library')}">See all →</a></div>
          <ul class="list">${nowPlayingRow(recent.nowPlaying)}${recent.items.map((s) => scrobbleRow(s, { isMe: profile.isMe }))}</ul>
          ${recent.items.length ? '' : html`<p class="muted">No scrobbles yet.</p>`}</section>
        <section class="card"><div class="card-head"><h2>Top albums</h2><form class="period-form">${periodSelect(period)}</form></div>${coverGrid(albums.items, 'albums')}</section>
      </div>
      <div>
        <section class="card"><div class="card-head"><h2>Top artists · ${periodLabel(period)}</h2></div>${rankedList(artists.items, 'artists', { user: true })}</section>
        <section class="card"><div class="card-head"><h2>Top tracks · ${periodLabel(period)}</h2></div>${rankedList(tracks.items, 'tracks', { user: true })}</section>
      </div>
    </div>`);
  bindFollow();
  bindRowActions(ctx, () => userPage(ctx));
  bindPeriod(ctx);
}

function bindPeriod(ctx) {
  ctx.el.onchange = (e) => {
    if (e.target.name !== 'period') return;
    const url = new URL(location.href);
    url.searchParams.set('period', e.target.value);
    url.searchParams.delete('page');
    navigate(url.pathname + url.search, true);
  };
}

async function userLibrary(ctx, { profile, head, enc, bindFollow }) {
  const page = Number(ctx.query.get('page')) || 1;
  const r = await api(`/users/${enc}/recent?limit=50&page=${page}`);
  ctx.render(html`${head}<section class="card">
    <div class="card-head"><h2>${fmt(r.total)} scrobbles</h2>${profile.isMe ? html`<a class="btn small" href="/scrobble">+ Add scrobble</a>` : ''}</div>
    <ul class="list lib">${page === 1 ? nowPlayingRow(r.nowPlaying) : ''}${groupByDay(r.items, { isMe: profile.isMe })}</ul>
    ${pager(page, r.total, r.limit)}</section>`);
  bindFollow();
  ctx.onPage = (p) => { const url = new URL(location.href); url.searchParams.set('page', p); navigate(url.pathname + url.search); };
  bindRowActions(ctx, () => userPage(ctx));
}

async function userTop(ctx, { head, tab, enc, bindFollow }) {
  const period = ctx.query.get('period') || '1month';
  const page = Number(ctx.query.get('page')) || 1;
  const limit = 50;
  const [r, stats] = await Promise.all([
    api(`/users/${enc}/top/${tab}?period=${period}&limit=${limit}&page=${page}`),
    api(`/users/${enc}/stats?period=${period}&tz=${tzOffset()}`),
  ]);
  const total = stats.totals[tab];
  ctx.render(html`${head}<section class="card">
    <div class="card-head"><h2>${fmt(total)} ${tab} · ${periodLabel(period)}</h2><form>${periodSelect(period, stats.years.map((y) => y.year))}</form></div>
    ${rankedList(r.items, tab, { offset: (page - 1) * limit, user: true })}
    ${pager(page, total, limit).toString().replace('← Newer', '← Previous').replace('Older →', 'Next →')}</section>`);
  bindFollow();
  bindPeriod(ctx);
  ctx.onPage = (p) => { const url = new URL(location.href); url.searchParams.set('page', p); navigate(url.pathname + url.search); };
  bindRowActions(ctx, () => userPage(ctx));
}

async function userLoved(ctx, { head, enc, bindFollow }) {
  const page = Number(ctx.query.get('page')) || 1;
  const r = await api(`/users/${enc}/loved?page=${page}`);
  ctx.render(html`${head}<section class="card"><h2>${fmt(r.total)} loved tracks</h2>
    ${r.items.length ? html`<ul class="list">${r.items.map((t) => html`<li>${trackArt(t.artist, t.track)}
      <div class="main"><div class="title"><a href="${trackUrl(t.artist, t.track)}">${t.track}</a></div><div class="sub"><a href="${artistUrl(t.artist)}">${t.artist}</a></div></div>
      <span class="meta">loved ${ago(t.lovedAt)}</span></li>`)}</ul>` : html`<p class="muted">No loved tracks yet. Hit ♡ next to any track to love it.</p>`}
    ${pager(page, r.total, r.limit)}</section>`);
  bindFollow();
  ctx.onPage = (p) => navigate(`${location.pathname}?page=${p}`);
  bindRowActions(ctx, () => userPage(ctx));
}

async function userPeople(ctx, { head, tab, enc, bindFollow }) {
  const r = await api(`/users/${enc}/${tab}`);
  ctx.render(html`${head}<section class="card"><h2>${tab === 'following' ? 'Following' : 'Followers'}</h2>
    ${r.items.length ? html`<ul class="list">${r.items.map((p) => html`<li>${art(p.username, { round: true })}<div class="main"><a class="title" href="${userUrl(p.username)}">${p.username}</a></div></li>`)}</ul>`
      : html`<p class="muted">Nobody yet.</p>`}</section>`);
  bindFollow();
}

async function userStats(ctx, { head, enc, bindFollow }) {
  const period = ctx.query.get('period') || '12month';
  const s = await api(`/users/${enc}/stats?period=${period}&tz=${tzOffset()}`);
  const t = s.totals;
  const days = Math.max(1, Math.round(((Math.min(s.range.to, Date.now() / 1000)) - Math.max(s.range.from, t.firstTs || s.range.from)) / 86400));
  const hourData = s.clock.hours.map((v, h) => ({ label: `${h}`, value: v, title: `${String(h).padStart(2, '0')}:00–${String(h).padStart(2, '0')}:59 · ${fmt(v)} scrobbles` }));
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const weekData = [1, 2, 3, 4, 5, 6, 0].map((i) => ({ label: wd[i], value: s.clock.weekdays[i] }));
  const peakHour = s.clock.hours.indexOf(Math.max(...s.clock.hours));
  ctx.render(html`${head}
    <div class="card-head" style="margin-bottom:1rem"><h2>Listening report · ${periodLabel(period)}</h2><form>${periodSelect(period, s.years.map((y) => y.year))}</form></div>
    <div class="tiles">
      <div class="tile"><div class="label">Scrobbles</div><div class="value">${fmt(t.scrobbles)}</div></div>
      <div class="tile"><div class="label">Listening time</div><div class="value">${duration(t.msListened)}</div></div>
      <div class="tile"><div class="label">Artists</div><div class="value">${fmt(t.artists)}</div></div>
      <div class="tile"><div class="label">Albums</div><div class="value">${fmt(t.albums)}</div></div>
      <div class="tile"><div class="label">Tracks</div><div class="value">${fmt(t.tracks)}</div></div>
      <div class="tile"><div class="label">Per day</div><div class="value">${fmt(Math.round(t.scrobbles / days))}</div></div>
    </div>
    <section class="card"><h2>Scrobbles over time</h2>${barChart(timeline(s.daily, s.range.from, s.range.to))}</section>
    <div class="grid-2-even">
      <section class="card"><h2>Listening clock</h2>${t.scrobbles ? html`<p class="muted small">You listen most around ${String(peakHour).padStart(2, '0')}:00.</p>` : ''}${barChart(hourData, { height: 200, labelEvery: 3, width: 440 })}</section>
      <section class="card"><h2>Days of the week</h2>${barChart(weekData, { height: 200, labelEvery: 1, width: 440 })}</section>
    </div>
    <div class="grid-2-even">
      <section class="card"><h2>Artists discovered</h2><p class="muted small">First scrobbled in this period.</p>
        ${s.newArtists.length ? html`<ol class="list">${s.newArtists.map((a) => html`<li>${artistArt(a.name)}<div class="main"><div class="title"><a href="${artistUrl(a.name)}">${a.name}</a></div><div class="sub">first played ${dateStr(a.firstTs)}</div></div><span class="meta">${fmt(a.plays)} plays</span></li>`)}</ol>` : html`<p class="muted">None.</p>`}</section>
      <section class="card"><h2>Year by year</h2>${barChart(s.years.map((y) => ({ label: y.year, value: y.plays })), { height: 200, labelEvery: 1, width: 440 })}
        <h3 style="margin-top:1.2rem">Where scrobbles came from</h3>
        <table class="simple">${s.sources.map((x) => html`<tr><td>${x.source}</td><td class="right">${fmt(x.plays)}</td></tr>`)}</table></section>
    </div>`);
  bindFollow();
  bindPeriod(ctx);
}

/* =================== catalog pages =================== */

export async function artistPage(ctx) {
  const [name] = ctx.params;
  const r = await api(`/artist/${encodeURIComponent(name)}?tz=${tzOffset()}`);
  const a = r.artist;
  const mine = r.stats.mine;
  ctx.render(html`
    <div class="profile-head entity">${artistArt(a.name, { round: false, large: true })}
      <div><div class="muted small">Artist</div><h1>${a.name}</h1>
        <div class="metrics">${isLocal() ? '' : statMetric('Listeners', fmt(r.stats.listeners))}${statMetric(isLocal() ? 'Your scrobbles' : 'Scrobbles', fmt(r.stats.plays))}
          ${mine && !isLocal() ? statMetric('Your scrobbles', fmt(mine.plays)) : ''}${mine?.firstTs ? statMetric('You first played', dateStr(mine.firstTs)) : ''}</div>
        <div class="row" style="margin-top:.8rem" id="tags">${tagsBlock(r.tags)}</div>
      </div></div>
    <div class="grid-2">
      <div>
        ${isLocal() ? '' : html`<section class="card"><h2>Top tracks</h2>${rankedList(r.topTracks, 'tracks')}</section>`}
        ${r.myTopTracks.length ? html`<section class="card"><h2>Your top tracks</h2>${rankedList(r.myTopTracks, 'tracks', { user: true })}</section>` : ''}
        ${r.myDaily.length ? html`<section class="card"><h2>Your listening history</h2>${barChart(timeline(r.myDaily, 0, Date.now() / 1000))}</section>` : ''}
        <section class="card"><h2>Albums</h2>${coverGrid(r.topAlbums, 'albums')}</section>
      </div>
      <div>
        <section class="card"><h2>Similar artists</h2><p class="muted small">Based on what ${isLocal() ? 'you play' : 'people here play'} alongside ${a.name}.</p>
          ${r.similar.length ? html`<ul class="list">${r.similar.map((s) => html`<li>${artistArt(s.name)}<div class="main"><a class="title" href="${artistUrl(s.name)}">${s.name}</a></div><span class="meta">${s.match}% match</span></li>`)}</ul>`
            : html`<p class="muted">Not enough listening data yet.</p>`}</section>
        ${isLocal() ? '' : html`<section class="card"><h2>Top listeners</h2>${listenersList(r.topListeners)}</section>`}
      </div>
    </div>`);
  bindRowActions(ctx, () => artistPage(ctx));
  const tags = ctx.el.querySelector('#tags');
  tags.onsubmit = async (e) => {
    e.preventDefault();
    const tag = new FormData(e.target).get('tag');
    try { tags.innerHTML = tagsBlock(await api(`/artist/${encodeURIComponent(a.name)}/tags`, { method: 'POST', body: { tag } })).toString(); } catch (err) { toast(err.message, true); }
  };
  tags.addEventListener('click', async (e) => {
    const x = e.target.closest('[data-untag]');
    if (!x) return;
    e.preventDefault();
    tags.innerHTML = tagsBlock(await api(`/artist/${encodeURIComponent(a.name)}/tags/${encodeURIComponent(x.dataset.untag)}`, { method: 'DELETE' })).toString();
  });
}

function tagsBlock(tags) {
  const mine = new Set(tags.mine);
  return html`${tags.all.map((t) => html`<a class="pill" href="${tagUrl(t.tag)}">${t.tag}${mine.has(t.tag) ? html`<span class="x" data-untag="${t.tag}" title="Remove your tag">×</span>` : ''}</a>`)}
    ${state.me ? html`<form class="row" style="gap:.3rem"><input name="tag" type="text" placeholder="Add a tag" maxlength="40" style="width:9rem;padding:.2rem .6rem" required><button class="btn small">Tag</button></form>` : ''}`;
}

const listenersList = (ls) => (ls.length ? html`<ol class="list">${ls.map((l) => html`<li>${art(l.username, { round: true })}<div class="main"><a class="title" href="${userUrl(l.username)}">${l.username}</a></div><span class="meta">${fmt(l.plays)} plays</span></li>`)}</ol>`
  : html`<p class="muted">No public listeners yet.</p>`);

export async function trackPage(ctx) {
  const [artist, track] = ctx.params;
  const r = await api(`/artist/${encodeURIComponent(artist)}/track/${encodeURIComponent(track)}?tz=${tzOffset()}`);
  const mine = r.stats.mine;
  ctx.render(html`
    <div class="profile-head entity">${trackArt(r.artist.name, r.track.title, { large: true })}
      <div><div class="muted small">Track</div><h1>${r.track.title}</h1>
        <div class="muted">by <a href="${artistUrl(r.artist.name)}">${r.artist.name}</a>${r.albums[0] ? html` · from <a href="${albumUrl(r.artist.name, r.albums[0].name)}">${r.albums[0].name}</a>` : ''}
          ${r.track.durationMs ? ` · ${Math.floor(r.track.durationMs / 60000)}:${String(Math.round(r.track.durationMs / 1000) % 60).padStart(2, '0')}` : ''}</div>
        <div class="metrics">${isLocal() ? '' : statMetric('Listeners', fmt(r.stats.listeners))}${statMetric(isLocal() ? 'Your scrobbles' : 'Scrobbles', fmt(r.stats.plays))}${mine && !isLocal() ? statMetric('Your scrobbles', fmt(mine.plays)) : ''}</div>
        ${state.me ? html`<div class="row" style="margin-top:.8rem">
          <button class="btn ${r.loved ? '' : 'primary'}" data-love="${r.loved ? '0' : '1'}" data-artist="${r.artist.name}" data-track="${r.track.title}" id="love-big">${r.loved ? '♥ Loved' : '♡ Love'}</button>
          <button class="btn" id="scrobble-now">Scrobble now</button>
          ${r.track.spotifyUri ? html`<a class="btn" href="https://open.spotify.com/track/${r.track.spotifyUri.split(':').pop()}" target="_blank" rel="noopener">Open in Spotify ↗</a>` : ''}</div>` : ''}
      </div></div>
    <div class="grid-2">
      <div>
        ${r.myDaily.length ? html`<section class="card"><h2>Your listening history</h2>${barChart(timeline(r.myDaily, 0, Date.now() / 1000))}</section>` : ''}
        <section class="card"><h2>Your scrobbles</h2>${r.myRecent.length ? html`<ul class="list">${r.myRecent.map((s) => html`<li><div class="main">${new Date(s.ts * 1000).toLocaleString()}</div><span class="meta">${s.album || ''} · ${s.source}</span></li>`)}</ul>` : html`<p class="muted">You haven't scrobbled this track.</p>`}</section>
      </div>
      <div>
        ${isLocal() ? '' : html`<section class="card"><h2>Top listeners</h2>${listenersList(r.topListeners)}</section>`}
        ${r.albums.length ? html`<section class="card"><h2>Appears on</h2><ul class="list">${r.albums.map((al) => html`<li>${albumArt(r.artist.name, al.name)}<div class="main"><a class="title" href="${albumUrl(r.artist.name, al.name)}">${al.name}</a></div></li>`)}</ul></section>` : ''}
      </div>
    </div>`);
  ctx.el.onclick = async (e) => {
    if (e.target.closest('#love-big')) {
      await api('/love', { method: 'POST', body: { artist: r.artist.name, track: r.track.title, loved: !r.loved } });
      return trackPage(ctx);
    }
    if (e.target.closest('#scrobble-now')) {
      await api('/scrobbles', { method: 'POST', body: { artist: r.artist.name, track: r.track.title, album: r.albums[0]?.name } });
      toast('Scrobbled!');
      return trackPage(ctx);
    }
  };
}

export async function albumPage(ctx) {
  const [artist, album] = ctx.params;
  const r = await api(`/artist/${encodeURIComponent(artist)}/album/${encodeURIComponent(album)}`);
  const max = r.tracks[0]?.plays || 1;
  ctx.render(html`
    <div class="profile-head entity">${albumArt(r.artist.name, r.album.title, { size: 160, large: true })}
      <div><div class="muted small">Album</div><h1>${r.album.title}</h1><div class="muted">by <a href="${artistUrl(r.artist.name)}">${r.artist.name}</a></div>
        <div class="metrics">${isLocal() ? '' : statMetric('Listeners', fmt(r.stats.listeners))}${statMetric(isLocal() ? 'Your scrobbles' : 'Scrobbles', fmt(r.stats.plays))}${r.stats.mine && !isLocal() ? statMetric('Your scrobbles', fmt(r.stats.mine.plays)) : ''}</div></div></div>
    <div class="grid-2">
      <section class="card"><h2>Tracks</h2><ol class="list">${r.tracks.map((t, i) => html`<li class="bar-row"><span class="barfill" style="width:${(t.plays / max) * 100}%"></span>
        <span class="rank">${i + 1}</span><div class="main"><a class="title" href="${trackUrl(r.artist.name, t.name)}">${t.name}</a></div>
        <span class="meta">${fmt(t.plays)} plays${state.me && !isLocal() ? ` · ${fmt(t.myPlays)} yours` : ''}</span></li>`)}</ol></section>
      ${isLocal() ? '' : html`<section class="card"><h2>Top listeners</h2>${listenersList(r.topListeners)}</section>`}
    </div>`);
}

export async function tagPage(ctx) {
  const [tag] = ctx.params;
  const r = await api(`/tag/${encodeURIComponent(tag)}`);
  ctx.render(html`<h1>Tag: ${tag}</h1><section class="card"><h2>Artists tagged “${tag}”</h2>
    ${r.artists.length ? html`<ul class="list">${r.artists.map((a) => html`<li>${artistArt(a.name)}<div class="main"><a class="title" href="${artistUrl(a.name)}">${a.name}</a></div><span class="meta">${fmt(a.taggers)} ${a.taggers === 1 ? 'person' : 'people'} · ${fmt(a.plays)} plays</span></li>`)}</ul>` : html`<p class="muted">No artists have this tag.</p>`}</section>`);
}

/* =================== charts, search, scrobble =================== */

export async function chartsPage(ctx) {
  const period = ctx.query.get('period') || '7day';
  const r = await api(`/charts?period=${period}`);
  ctx.render(html`<div class="card-head" style="margin-bottom:1rem"><h1 style="margin:0">Charts</h1><form>${periodSelect(period)}</form></div>
    <p class="muted">What everyone on this server is listening to · ${periodLabel(period)}</p>
    <div class="grid-2-even">
      <section class="card"><h2>Top artists</h2>${rankedList(r.artists, 'artists')}</section>
      <section class="card"><h2>Top tracks</h2>${rankedList(r.tracks, 'tracks')}</section>
    </div>
    <div class="grid-2-even">
      <section class="card"><h2>Most active listeners</h2>${listenersList(r.users)}</section>
      <section class="card"><h2>Popular tags</h2>${r.tags.length ? html`<div class="row">${r.tags.map((t) => html`<a class="pill" href="${tagUrl(t.tag)}">${t.tag} <span class="muted">${t.n}</span></a>`)}</div>` : html`<p class="muted">Nobody has tagged anything yet. Add tags from any artist page.</p>`}</section>
    </div>`);
  bindPeriod(ctx);
}

export async function searchPage(ctx) {
  const q = ctx.query.get('q') || '';
  document.querySelector('#search-form input').value = q;
  const r = await api(`/search?q=${encodeURIComponent(q)}`);
  const none = !r.artists.length && !r.tracks.length && !r.albums.length && !r.users.length;
  ctx.render(html`<h1>Results for “${q}”</h1>
    ${none ? html`<p class="muted">Nothing found. Only music that someone here has scrobbled can be found.</p>` : ''}
    <div class="grid-2-even">
      ${r.artists.length ? html`<section class="card"><h2>Artists</h2><ul class="list">${r.artists.map((a) => html`<li>${artistArt(a.name)}<div class="main"><a class="title" href="${artistUrl(a.name)}">${a.name}</a></div><span class="meta">${fmt(a.plays)} plays</span></li>`)}</ul></section>` : ''}
      ${r.tracks.length ? html`<section class="card"><h2>Tracks</h2><ul class="list">${r.tracks.map((t) => html`<li>${trackArt(t.artist, t.name)}<div class="main"><a class="title" href="${trackUrl(t.artist, t.name)}">${t.name}</a><div class="sub">${t.artist}</div></div><span class="meta">${fmt(t.plays)} plays</span></li>`)}</ul></section>` : ''}
      ${r.albums.length ? html`<section class="card"><h2>Albums</h2><ul class="list">${r.albums.map((t) => html`<li>${albumArt(t.artist, t.name)}<div class="main"><a class="title" href="${albumUrl(t.artist, t.name)}">${t.name}</a><div class="sub">${t.artist}</div></div><span class="meta">${fmt(t.plays)} plays</span></li>`)}</ul></section>` : ''}
      ${r.users.length ? html`<section class="card"><h2>People</h2>${listenersList(r.users.map((u) => ({ ...u, plays: 0 }))).toString().replace(/<span class="meta">0 plays<\/span>/g, '')}</section>` : ''}
    </div>`);
}

export async function scrobblePage(ctx) {
  if (!state.me) return navigate('/login?next=/scrobble', true);
  const local = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  ctx.render(html`<div class="card" style="max-width:560px;margin:0 auto">
    <h1>Add a scrobble</h1>
    <p class="muted">Record a play by hand — handy for vinyl, live sets or anything your scrobbler missed.</p>
    <form id="scrobble-form">
      <div class="field"><label>Artist<input name="artist" type="text" required autofocus></label></div>
      <div class="field"><label>Track<input name="track" type="text" required></label></div>
      <div class="field"><label>Album <span class="muted small">(optional)</span><input name="album" type="text"></label></div>
      <div class="field"><label>When<input name="when" type="datetime-local" value="${local}" max="${local}"></label></div>
      <button class="btn primary">Scrobble</button>
    </form></div>`);
  ctx.el.querySelector('#scrobble-form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(e.target));
    try {
      const r = await api('/scrobbles', { method: 'POST', body: { artist: fd.artist, track: fd.track, album: fd.album, ts: Math.floor(new Date(fd.when).getTime() / 1000) } });
      toast(r.result === 'inserted' ? `Scrobbled ${fd.track}` : 'That scrobble already exists');
      e.target.track.value = '';
      e.target.track.focus();
    } catch (err) { toast(err.message, true); }
  };
}
