// Small rendering toolkit: escaped HTML templates, formatting, generated cover art.

class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Raw(String(s));

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

function render(v) {
  if (v == null || v === false) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  return esc(v);
}

/** Tagged template: interpolations are HTML-escaped unless wrapped in raw() or produced by html``. */
export function html(strings, ...vals) {
  let out = '';
  strings.forEach((s, i) => { out += s; if (i < vals.length) out += render(vals[i]); });
  return new Raw(out);
}

/* ---------- API ---------- */

/** True inside the Android app, where the API runs on the phone instead of a server. */
export const isLocal = () => !!window.TrackFMLocal;

export async function api(path, { method = 'GET', body } = {}) {
  if (window.TrackFMLocal) {
    const r = await window.TrackFMLocal.api(path, { method, body });
    if (r.status >= 400) throw Object.assign(new Error(r.data?.error || `Request failed (${r.status})`), { status: r.status, data: r.data });
    return r.data;
  }
  const opts = { method, headers: {} };
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['content-type'] = 'application/json'; }
  const res = await fetch('/api' + path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { status: res.status, data });
  return data;
}

/* ---------- links ---------- */

const enc = encodeURIComponent;
export const userUrl = (u, tab = '') => `/user/${enc(u)}${tab ? '/' + tab : ''}`;
export const artistUrl = (a) => `/artist/${enc(a)}`;
export const trackUrl = (a, t) => `/artist/${enc(a)}/track/${enc(t)}`;
export const albumUrl = (a, al) => `/artist/${enc(a)}/album/${enc(al)}`;
export const tagUrl = (t) => `/tag/${enc(t)}`;

/* ---------- formatting ---------- */

export const fmt = (n) => Number(n || 0).toLocaleString();

export function ago(ts) {
  const s = Math.floor(Date.now() / 1000) - ts;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
  return dateStr(ts);
}
export const dateStr = (ts) => new Date(ts * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
export const timeStr = (ts) => new Date(ts * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
export const dayKey = (ts) => new Date(ts * 1000).toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

export function duration(ms) {
  const h = ms / 3600000;
  if (h >= 48) return `${fmt(Math.round(h / 24))} days`;
  if (h >= 1) return `${fmt(Math.round(h))} hours`;
  return `${Math.round(ms / 60000)} min`;
}

export const tzOffset = () => -new Date().getTimezoneOffset();

/* ---------- cover art ---------- */

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function initials(name) {
  const words = String(name).replace(/^the\s+/i, '').split(/[\s\-_/&]+/).filter((w) => /\w/.test(w));
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || '?').slice(0, 2)).toUpperCase();
}
/**
 * A deterministic gradient square with initials. If `img` ({ kind, artist, name }) is given, the real
 * cover/picture from /api/art is layered on top once it loads; the gradient stays as the placeholder.
 */
export function art(name, { size, round, img, large } = {}) {
  const h = hash(String(name).toLowerCase());
  const a = h % 360, b = (a + 40 + (h >> 9) % 80) % 360, ang = (h >> 3) % 360;
  const style = `background:linear-gradient(${ang}deg,hsl(${a} 60% 42%),hsl(${b} 70% 28%));` +
    (size ? `width:${size}px;height:${size}px;font-size:${Math.round(size / 2.6)}px;` : '') + (round ? 'border-radius:50%;' : '');
  let src = '';
  if (img?.artist) {
    const q = new URLSearchParams({ artist: img.artist });
    if (img.name) q.set('name', img.name);
    if (large) q.set('size', 'large');
    src = `/api/art/${img.kind}?${q}`;
  }
  return html`<span class="art" style="${style}" aria-hidden="true">${initials(name)}${src
    ? html`<img src="${src}" alt="" loading="lazy" decoding="async" onload="this.classList.add('ok')" onerror="this.remove()">` : ''}</span>`;
}

export const artistArt = (artist, opts = {}) => art(artist, { round: true, ...opts, img: { kind: 'artist', artist } });
export const albumArt = (artist, album, opts = {}) => art(album, { ...opts, img: { kind: 'album', artist, name: album } });
export const trackArt = (artist, track, opts = {}) => art(track, { ...opts, img: { kind: 'track', artist, name: track } });

/* ---------- toasts & misc ---------- */

let toastTimer;
export function toast(message, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.className = 'show' + (isError ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, 3500);
}

export const PERIODS = [
  ['7day', 'Last 7 days'], ['1month', 'Last 30 days'], ['3month', 'Last 90 days'],
  ['6month', 'Last 180 days'], ['12month', 'Last 365 days'], ['overall', 'All time'],
];

export function periodSelect(current, years = []) {
  const thisYear = new Date().getFullYear();
  const ys = years.length ? years : Array.from({ length: 6 }, (_, i) => String(thisYear - i));
  return html`<select name="period" aria-label="Time period">
    ${PERIODS.map(([v, l]) => html`<option value="${v}" ${v === current ? raw('selected') : ''}>${l}</option>`)}
    <optgroup label="Year">
      ${[...ys].sort().reverse().map((y) => html`<option value="${y}" ${y === current ? raw('selected') : ''}>${y}</option>`)}
    </optgroup>
  </select>`;
}

export const periodLabel = (p) => (PERIODS.find(([v]) => v === p)?.[1]) || p;

export function pager(page, total, limit) {
  const pages = Math.max(1, Math.ceil(total / limit));
  if (pages <= 1) return '';
  return html`<div class="pager">
    <button class="btn small" data-page="${page - 1}" ${page <= 1 ? raw('disabled') : ''}>← Newer</button>
    <span class="muted small">Page ${fmt(page)} of ${fmt(pages)}</span>
    <button class="btn small" data-page="${page + 1}" ${page >= pages ? raw('disabled') : ''}>Older →</button>
  </div>`;
}
