// Dependency-free SVG charts.
import { html, raw, fmt, esc } from './ui.js';

/**
 * Vertical bar chart. data: [{ label, value, title }]
 * labelEvery: show every nth x label (auto by default).
 */
export function barChart(data, { height = 180, labelEvery, width = 800 } = {}) {
  if (!data.length) return html`<p class="muted">Nothing here yet.</p>`;
  const W = width, H = height, padL = 36, padB = 22, padT = 8;
  const max = Math.max(1, ...data.map((d) => d.value));
  const nice = niceMax(max);
  const bw = (W - padL) / data.length;
  const gap = Math.min(4, bw * 0.2);
  const every = labelEvery || Math.max(1, Math.ceil(data.length / 12));
  let svg = '';
  for (let i = 0; i <= 4; i++) {
    const y = padT + (H - padT - padB) * (1 - i / 4);
    svg += `<line class="grid" x1="${padL}" x2="${W}" y1="${y}" y2="${y}"/>`;
    svg += `<text class="axis" x="${padL - 6}" y="${y + 3}" text-anchor="end">${fmt(Math.round((nice * i) / 4))}</text>`;
  }
  data.forEach((d, i) => {
    const h = ((H - padT - padB) * d.value) / nice;
    const x = padL + i * bw + gap / 2;
    svg += `<rect class="bar" x="${x.toFixed(1)}" y="${(H - padB - h).toFixed(1)}" width="${Math.max(1, bw - gap).toFixed(1)}" height="${Math.max(0, h).toFixed(1)}" rx="2"><title>${esc(d.title || `${d.label}: ${fmt(d.value)}`)}</title></rect>`;
    if (i % every === 0) svg += `<text class="axis" x="${(x + (bw - gap) / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle">${esc(d.label)}</text>`;
  });
  return html`<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">${raw(svg)}</svg>`;
}

function niceMax(v) {
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return v;
}

/**
 * Turn sparse per-day counts [{ day: 'YYYY-MM-DD', plays }] into a continuous series,
 * bucketed by day, week or month depending on the span.
 */
export function timeline(daily, fromTs, toTs) {
  if (!daily.length) return [];
  const first = Math.max(fromTs * 1000, Date.parse(daily[0].day + 'T00:00:00Z'));
  const last = Math.min(toTs * 1000, Date.now());
  const spanDays = (last - first) / 864e5;
  const unit = spanDays <= 62 ? 'day' : spanDays <= 400 ? 'week' : 'month';
  const counts = new Map(daily.map((d) => [d.day, d.plays]));
  const out = [];
  const cur = new Date(first);
  cur.setUTCHours(0, 0, 0, 0);
  if (unit === 'week') cur.setUTCDate(cur.getUTCDate() - ((cur.getUTCDay() + 6) % 7));
  if (unit === 'month') cur.setUTCDate(1);
  const monthFmt = { month: 'short', year: '2-digit', timeZone: 'UTC' };
  const dayFmt = { month: 'short', day: 'numeric', timeZone: 'UTC' };
  while (cur.getTime() <= last) {
    const start = new Date(cur);
    if (unit === 'day') cur.setUTCDate(cur.getUTCDate() + 1);
    else if (unit === 'week') cur.setUTCDate(cur.getUTCDate() + 7);
    else cur.setUTCMonth(cur.getUTCMonth() + 1);
    let value = 0;
    for (const d = new Date(start); d < cur; d.setUTCDate(d.getUTCDate() + 1)) value += counts.get(d.toISOString().slice(0, 10)) || 0;
    const label = start.toLocaleDateString(undefined, unit === 'month' ? monthFmt : dayFmt);
    out.push({ label, value, title: `${unit === 'week' ? 'Week of ' : ''}${start.toLocaleDateString(undefined, unit === 'month' ? { month: 'long', year: 'numeric', timeZone: 'UTC' } : { ...dayFmt, year: 'numeric' })}: ${fmt(value)} scrobbles` });
  }
  return out;
}
