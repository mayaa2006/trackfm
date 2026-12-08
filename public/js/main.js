import { api, html, userUrl } from './ui.js';
import * as P from './pages.js';
import { settingsPage, authorizePage } from './settings.js';
import { importPage } from './import.js';

export const state = { me: null, apiToken: null, spotify: null, config: {} };

export async function refreshMe() {
  const r = await api('/me');
  state.me = r.user;
  state.apiToken = r.apiToken || null;
  state.spotify = r.spotify || null;
  state.config = r.config || {};
  renderNav();
}

function renderNav() {
  const nav = document.getElementById('nav');
  nav.innerHTML = state.me
    ? html`<a href="/" data-nav="home">Home</a>
        <a href="/charts" data-nav="charts">Charts</a>
        <a href="/import" data-nav="import">Import</a>
        <a href="${userUrl(state.me.username)}" data-nav="me">${state.me.username}</a>
        <a href="/settings" data-nav="settings" title="Settings">Settings</a>`.toString()
    : html`<a href="/charts" data-nav="charts">Charts</a>
        <a href="/login" data-nav="login">Log in</a>
        <a href="/register" class="btn primary small">Sign up</a>`.toString();
}

const routes = [
  [/^\/$/, P.homePage],
  [/^\/login$/, (ctx) => P.authPage(ctx, 'login')],
  [/^\/register$/, (ctx) => P.authPage(ctx, 'register')],
  [/^\/authorize$/, authorizePage],
  [/^\/charts$/, P.chartsPage],
  [/^\/search$/, P.searchPage],
  [/^\/import$/, importPage],
  [/^\/settings$/, settingsPage],
  [/^\/scrobble$/, P.scrobblePage],
  [/^\/tag\/([^/]+)$/, P.tagPage],
  [/^\/user\/([^/]+)(?:\/([a-z]+))?$/, P.userPage],
  [/^\/artist\/([^/]+)\/track\/([^/]+)$/, P.trackPage],
  [/^\/artist\/([^/]+)\/album\/([^/]+)$/, P.albumPage],
  [/^\/artist\/([^/]+)$/, P.artistPage],
];

let renderSeq = 0;
export async function route() {
  const seq = ++renderSeq;
  const url = new URL(location.href);
  const el = document.getElementById('app');
  for (const [re, page] of routes) {
    const m = re.exec(url.pathname);
    if (!m) continue;
    const params = m.slice(1).map((p) => (p == null ? p : decodeURIComponent(p)));
    const ctx = {
      // A page that finishes loading after the user navigated away gets a detached element,
      // so its late handlers can't clobber the current page.
      get el() { return seq === renderSeq ? el : document.createElement('div'); },
      params, query: url.searchParams, state,
      // Render only if the user hasn't navigated away meanwhile.
      render: (content) => { if (seq === renderSeq) el.innerHTML = content.toString(); return seq === renderSeq; },
      stale: () => seq !== renderSeq,
    };
    el.onclick = el.onchange = el.onsubmit = null;
    document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === url.pathname));
    try {
      await page(ctx);
    } catch (err) {
      if (seq !== renderSeq) return;
      if (err.status === 401) return navigate('/login?next=' + encodeURIComponent(url.pathname + url.search), true);
      el.innerHTML = html`<div class="card"><h2>${err.status === 404 ? 'Not found' : err.status === 403 ? 'Private' : 'Something went wrong'}</h2><p class="muted">${err.message}</p></div>`.toString();
    }
    return;
  }
  el.innerHTML = html`<div class="card"><h2>Page not found</h2><p><a href="/">Go home</a></p></div>`.toString();
}

export function navigate(to, replace = false) {
  if (replace) history.replaceState(null, '', to); else history.pushState(null, '', to);
  window.scrollTo(0, 0);
  route();
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href]');
  if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || a.target || a.hasAttribute('download')) return;
  const href = a.getAttribute('href');
  if (!href.startsWith('/') || href.startsWith('//') || href.startsWith('/api/')) return;
  e.preventDefault();
  navigate(href);
});
window.addEventListener('popstate', route);

document.getElementById('search-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = new FormData(e.target).get('q').trim();
  if (q) navigate('/search?q=' + encodeURIComponent(q));
});

refreshMe().then(route, route);
