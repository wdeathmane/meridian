// Shared DOM helpers, icons, formatting, and the API wrapper. No view logic here.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** Build an element. All text goes through textContent — names can come from other devices. */
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'checked' || k === 'disabled' || k === 'value' || k === 'hidden') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

// One icon set, one grid (16px), one stroke weight. Paths only — never emoji or mixed sources.
const ICONS = {
  play: '<path d="M5 3.500v9l7-4.500-7-4.500Z"/>',
  pause: '<path d="M5.500 3.500v9M10.500 3.500v9"/>',
  stop: '<rect x="4" y="4" width="8" height="8" rx="1"/>',
  search: '<circle cx="7" cy="7" r="4.200"/><path d="m10.200 10.200 3.300 3.300"/>',
  trash: '<path d="M3 4.500h10M6.500 4.500V3h3v1.500M4.500 4.500l.600 8.500h5.800l.600-8.500"/>',
  locate: '<circle cx="8" cy="8" r="4.500"/><path d="M8 1.500v3M8 11.500v3M1.500 8h3M11.500 8h3"/>',
  refresh: '<path d="M13 8a5 5 0 1 1-1.600-3.700M13 2.500v3h-3"/>',
  target: '<circle cx="8" cy="8" r="5.500"/><circle cx="8" cy="8" r="1.500"/>',
  me: '<path d="M13.500 2.500 2.500 7l4.700 1.800L9 13.500l4.500-11Z"/>',
};

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICONS[name] || '';
  return svg;
}

/** Icon-only button with an accessible name and tooltip. */
export function iconButton(name, label, onclick, extra = '') {
  return h('button', { class: `icon-btn sm quiet ${extra}`, 'aria-label': label, title: label, onclick }, icon(name));
}

// ---------- feedback ----------
let toastTimer = null;
export function toast(message, isError = false) {
  const el = $('#toast');
  el.textContent = message;
  el.className = `toast${isError ? ' error' : ''}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), isError ? 8000 : 2800);
}

/** Call the main process. Failures are always shown unless the caller handles them (`quiet`). */
export async function call(channel, payload, { quiet = false } = {}) {
  const res = await window.meridian.invoke(channel, payload);
  if (res.ok) return res.value;
  if (!quiet) toast(res.error, true);
  throw Object.assign(new Error(res.error), { code: res.code });
}

/** Styled confirmation. Resolves true only on explicit confirm. */
export function ask({ title, body, confirm = 'Confirm', danger = false }) {
  const dialog = $('#askDialog');
  $('#askTitle').textContent = title;
  $('#askBody').textContent = body;
  const ok = $('#askOk');
  ok.textContent = confirm;
  ok.className = danger ? 'danger' : 'primary';
  return new Promise((resolve) => {
    const finish = (value) => {
      ok.onclick = null;
      $('#askCancel').onclick = null;
      dialog.onclose = null;
      if (dialog.open) dialog.close();
      resolve(value);
    };
    ok.onclick = () => finish(true);
    $('#askCancel').onclick = () => finish(false);
    dialog.onclose = () => finish(false);
    dialog.showModal();
    $('#askCancel').focus();
  });
}

/** Run an async action from a button, disabling it meanwhile so it cannot double-fire. */
export async function busy(button, fn) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    return await fn();
  } catch {
    /* already reported by call() */
  } finally {
    button.disabled = false;
  }
}

// ---------- formatting ----------
export const fmtCoord = (p) => `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`;
export const fmtDist = (m) => (m >= 1000 ? `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)} km` : `${Math.round(m)} m`);
export function fmtDuration(sec) {
  if (sec < 60) return '<1 min';
  if (sec < 3600) return `${Math.round(sec / 60)} min`;
  return `${Math.floor(sec / 3600)} h ${Math.round((sec % 3600) / 60)} min`;
}
export function ago(ts) {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 10) return 'just now';
  if (s < 60) return `${Math.floor(s)} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(ts).toLocaleDateString();
}
export const clock = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

/** Great-circle length of a polyline in metres. */
export function pathLength(points) {
  const R = 6371008.8;
  const rad = (d) => (d * Math.PI) / 180;
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const s = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
    total += 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }
  return total;
}

export function fillSelect(sel, options) {
  const keep = sel.value;
  sel.replaceChildren(...options.map(([value, label]) => h('option', { value }, label)));
  if (options.some(([v]) => v === keep)) sel.value = keep;
}
