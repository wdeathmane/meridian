// Map: coordinate selection, place search, route drawing, zones, and the simulation transport.
/* global L */
import { $, $$, h, call, busy, ask, toast, icon, iconButton, fmtCoord, fmtDist, fmtDuration, ago, pathLength } from '../dom.js';
import { app, describeSim, simSignature, simulateAt, playRoute } from '../controller.js';

let map;
let pin = null;
let simMarker = null;
let simMarkerClass = '';
let lastSig = '';
let draft = [];
let drawing = false;
const layer = {};

// Markers are drawn as SVG in the app's own visual language (reticle, orbit, diamond), not stock pins.
const MARKS = {
  pin: '<circle cx="12" cy="12" r="6"/><path d="M12 1v6M12 17v6M1 12h6M17 12h6"/>',
  place: '<path d="M7 1.500 12.500 7 7 12.500 1.500 7Z"/>',
  contact: '<circle cx="9" cy="9" r="7"/><circle class="core" cx="9" cy="9" r="3"/>',
  me: '<circle cx="9" cy="9" r="7" stroke-opacity=".5"/><circle class="core" cx="9" cy="9" r="3.500"/>',
  sim: '<circle class="core" cx="15" cy="15" r="4"/><circle cx="15" cy="15" r="9" stroke-opacity=".45"/><g class="orbit"><circle class="core" cx="15" cy="2" r="1.800"/></g>',
};
const BOX = { pin: 24, place: 14, contact: 18, me: 18, sim: 30 };
function mark(kind, extra = '') {
  const size = BOX[kind];
  return L.divIcon({
    className: '',
    html: `<div class="mk mk-${kind} ${extra}"><svg viewBox="0 0 ${size} ${size}">${MARKS[kind]}</svg></div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}
const tip = { className: 'tip' };

// ---------- pin ----------
function getPin() {
  const a = $('#pinLat').value.trim();
  const b = $('#pinLon').value.trim();
  const lat = Number(a);
  const lon = Number(b);
  return a !== '' && b !== '' && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

function setPin(lat, lon, { pan = false, fill = true } = {}) {
  if (fill) {
    $('#pinLat').value = lat.toFixed(6);
    $('#pinLon').value = lon.toFixed(6);
  }
  if (!pin) {
    pin = L.marker([lat, lon], { icon: mark('pin'), draggable: true, zIndexOffset: 500, keyboard: false }).addTo(map);
    pin.on('dragend', () => {
      const p = pin.getLatLng();
      setPin(p.lat, p.lng);
    });
  } else {
    pin.setLatLng([lat, lon]);
  }
  if (pan) map.flyTo([lat, lon], Math.max(map.getZoom(), 14), { duration: 0.6 });
  renderTransport();
}

function needPin() {
  const p = getPin();
  if (!p) toast('Click the map, search for a place, or enter coordinates to set the pin first.', true);
  return p;
}

// ---------- search ----------
function parseCoords(text) {
  const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(text);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

async function runSearch() {
  const query = $('#searchInput').value.trim();
  const box = $('#searchResults');
  if (!query) return;
  const coords = parseCoords(query);
  if (coords) {
    box.hidden = true;
    setPin(coords.lat, coords.lon, { pan: true });
    return;
  }
  if (!app.state.settings.privacy.placeSearch) {
    box.hidden = false;
    box.replaceChildren(h('div', { class: 'empty' }, 'Place search is off. Paste coordinates as “lat, lon”, or turn search on in Settings.'));
    return;
  }
  box.hidden = false;
  box.replaceChildren(h('div', { class: 'empty' }, 'Searching…'));
  try {
    const results = await call('geo:search', { query }, { quiet: true });
    box.replaceChildren(
      ...(results.length
        ? results.map((r) => h('button', { type: 'button', onclick: () => { setPin(r.lat, r.lon, { pan: true }); box.hidden = true; } }, r.name))
        : [h('div', { class: 'empty' }, 'No places found for that search.')]));
  } catch (e) {
    box.replaceChildren(h('div', { class: 'empty' }, e.message));
  }
}

// ---------- layers ----------
function renderLayers() {
  const s = app.state;
  layer.zones.clearLayers();
  for (const z of s.zones) {
    L.circle([z.lat, z.lon], { radius: z.radiusM, color: '#7d859b', weight: 1, fillColor: '#86a6d8', fillOpacity: 0.05, dashArray: '3 5' })
      .bindTooltip(`${z.name} · ${fmtDist(z.radiusM)}`, tip).addTo(layer.zones);
  }
  layer.places.clearLayers();
  for (const p of s.profiles) {
    L.marker([p.lat, p.lon], { icon: mark('place'), keyboard: false }).bindTooltip(p.name, tip)
      .on('click', () => setPin(p.lat, p.lon)).addTo(layer.places);
  }
  layer.routes.clearLayers();
  for (const r of s.routes) {
    const active = s.sim && s.sim.active && s.sim.routeId === r.id;
    const color = active ? (s.sim.target === 'virtual' ? '#a79df0' : '#d8b56d') : '#4b5268';
    L.polyline(r.points.map((p) => [p.lat, p.lon]), { color, weight: active ? 2.5 : 1.5, opacity: 0.95 })
      .bindTooltip(r.name, { ...tip, sticky: true }).addTo(layer.routes);
  }
  layer.contacts.clearLayers();
  for (const c of s.contacts) {
    if (!c.last || !c.sharing) continue;
    const stale = Date.now() - c.last.ts > 10 * 60 * 1000;
    L.marker([c.last.lat, c.last.lon], { icon: mark(c.self ? 'me' : 'contact', stale ? 'stale' : ''), zIndexOffset: 300, keyboard: false })
      .bindTooltip(`${c.self ? `You · ${c.name}` : c.name} · ${ago(c.last.ts)}`, { ...tip, permanent: true, direction: 'top', offset: [0, -10] })
      .addTo(layer.contacts);
  }
}

/** This computer's own position, when the user has switched that on. */
function renderMe() {
  const me = app.state.me;
  layer.me.clearLayers();
  const btn = $('#meBtn');
  btn.setAttribute('aria-pressed', String(me.enabled));
  btn.replaceChildren(icon('me'), !me.enabled ? 'Show my location' : me.fix ? 'My location' : me.error ? 'My location unavailable' : 'Locating…');
  btn.title = me.error ? me.error.message : me.enabled ? 'This computer’s position from Windows. Click to centre the map on it.' : 'Show this computer’s position on the map';
  if (!me.fix) return;
  if (me.fix.acc) L.circle([me.fix.lat, me.fix.lon], { radius: me.fix.acc, color: '#86a6d8', weight: 1, opacity: 0.5, fillColor: '#86a6d8', fillOpacity: 0.06, interactive: false }).addTo(layer.me);
  L.marker([me.fix.lat, me.fix.lon], { icon: mark('me'), zIndexOffset: 400, keyboard: false })
    .bindTooltip(`You · this computer${me.fix.acc ? ` · ±${fmtDist(me.fix.acc)}` : ''}`, tip).addTo(layer.me);
}

function renderDraft() {
  layer.draft.clearLayers();
  if (draft.length) {
    L.polyline(draft.map((p) => [p.lat, p.lon]), { color: '#e9edf6', weight: 1.5, dashArray: '5 6' }).addTo(layer.draft);
    for (const p of draft) L.circleMarker([p.lat, p.lon], { radius: 3, color: '#e9edf6', weight: 1, fillColor: '#06080e', fillOpacity: 1 }).addTo(layer.draft);
  }
  $('#routeUndo').disabled = !draft.length;
  $('#routeSave').disabled = draft.length < 2;
  $('#routeHint').textContent = drawing
    ? `Drawing: ${draft.length} waypoint${draft.length === 1 ? '' : 's'}${draft.length > 1 ? ` · ${fmtDist(pathLength(draft))}` : ''}. Click the map to add more.`
    : 'Press Draw, then click the map to add waypoints.';
}

// ---------- simulation transport ----------
function renderTransport() {
  const s = app.state.sim || { phase: 'idle' };
  const buttons = [
    h('button', { class: 'primary grow', disabled: !getPin(), onclick: (e) => { const p = needPin(); if (p) busy(e.currentTarget, () => simulateAt(p)); } },
      s.active ? 'Move to pin' : 'Simulate at pin'),
  ];
  if (s.mode === 'route' && s.phase === 'running') buttons.push(h('button', { class: 'icon-btn', 'aria-label': 'Pause route', title: 'Pause route', onclick: (e) => busy(e.currentTarget, () => call('sim:pause')) }, icon('pause')));
  if (s.phase === 'paused') buttons.push(h('button', { class: 'icon-btn', 'aria-label': 'Resume route', title: 'Resume route', onclick: (e) => busy(e.currentTarget, () => call('sim:resume')) }, icon('play')));
  buttons.push(h('button', { disabled: !s.active, onclick: (e) => busy(e.currentTarget, () => call('sim:stop')) }, icon('stop'), 'Stop'));
  $('#transport').replaceChildren(...buttons);

  const speedRow = $('#speedRow');
  speedRow.hidden = s.mode !== 'route';
  if (s.mode === 'route' && document.activeElement !== $('#speedRange')) {
    $('#speedRange').value = Math.min(160, s.speedKmh);
    $('#speedOut').textContent = `${s.speedKmh} km/h`;
  }
}

function renderStatus() {
  const s = app.state.sim || { phase: 'idle' };
  const d = describeSim(s);
  const box = $('#simStatus');
  box.className = `status ${d.tone}`;
  box.replaceChildren(
    h('div', { class: 'row center' },
      h('b', { style: 'color:var(--ice);font-weight:500' }, d.label),
      d.scope ? h('span', { class: `tag ${d.scopeClass}` }, d.scope) : null,
      s.active && s.position ? h('span', { class: 'mono', id: 'simPos' }, fmtCoord(s.position)) : null),
    h('div', {}, d.detail),
    s.mode === 'route' ? h('div', { class: 'meter', style: `color:var(--${s.target === 'virtual' ? 'violet' : 'gold'})` }, h('i', { id: 'simMeter', style: `width:${Math.round((s.progress || 0) * 100)}%` })) : null);
}

function renderMarker() {
  const s = app.state.sim || {};
  if (s.active && s.position) {
    const cls = `${s.target !== 'virtual' ? 'device' : ''} ${s.phase === 'paused' || s.phase === 'recovering' ? 'paused' : ''}`;
    if (!simMarker) {
      simMarker = L.marker([s.position.lat, s.position.lon], { icon: mark('sim', cls), zIndexOffset: 900, interactive: false, keyboard: false }).addTo(map);
    } else {
      simMarker.setLatLng([s.position.lat, s.position.lon]);
      if (cls !== simMarkerClass) simMarker.setIcon(mark('sim', cls));
    }
    simMarkerClass = cls;
  } else if (simMarker) {
    simMarker.remove();
    simMarker = null;
  }
}

export function renderSim() {
  const s = app.state.sim;
  renderMarker();
  if (simSignature(s) !== lastSig) {
    lastSig = simSignature(s);
    renderTransport();
    renderStatus();
    renderLayers();
    return;
  }
  // Tick: text and meter only.
  const pos = $('#simPos');
  if (pos && s.position) pos.textContent = fmtCoord(s.position);
  const meter = $('#simMeter');
  if (meter) meter.style.width = `${Math.round((s.progress || 0) * 100)}%`;
  if (s.mode === 'route' && document.activeElement !== $('#speedRange')) $('#speedOut').textContent = `${s.speedKmh} km/h`;
}

// ---------- lists ----------
const empty = (text) => h('p', { class: 'empty' }, text);

function renderLists() {
  const s = app.state;
  $('#placeList').replaceChildren(...(s.profiles.length
    ? s.profiles.map((p) => h('div', { class: 'rowi' },
        h('div', { class: 'meta click', onclick: () => setPin(p.lat, p.lon, { pan: true }) }, h('b', {}, p.name), h('small', { class: 'mono' }, fmtCoord(p))),
        h('div', { class: 'actions' }, iconButton('trash', `Delete ${p.name}`, () => call('entity:delete', { collection: 'profiles', id: p.id }), 'danger'))))
    : [empty('No saved places. Set the pin, name it, and save.')]));

  $('#routeList').replaceChildren(...(s.routes.length
    ? s.routes.map((r) => {
        const len = pathLength(r.points);
        return h('div', { class: `rowi${s.sim && s.sim.active && s.sim.routeId === r.id ? ` active${s.sim.target !== 'virtual' ? ' device' : ''}` : ''}` },
          h('div', { class: 'meta click', onclick: () => map.flyToBounds(r.points.map((p) => [p.lat, p.lon]), { padding: [60, 60], duration: 0.6 }) },
            h('b', {}, r.name),
            h('small', {}, `${fmtDist(len)} · ${r.speedKmh} km/h · ${fmtDuration(len / (r.speedKmh / 3.6))}${r.loop ? ' · back and forth' : ''}`)),
          h('div', { class: 'actions' },
            iconButton('play', `Play ${r.name}`, (e) => busy(e.currentTarget, () => playRoute(r.id))),
            iconButton('trash', `Delete ${r.name}`, () => call('entity:delete', { collection: 'routes', id: r.id }), 'danger')));
      })
    : [empty('No routes yet.')]));

  $('#zoneList').replaceChildren(...(s.zones.length
    ? s.zones.map((z) => h('div', { class: 'rowi' },
        h('div', { class: 'meta click', onclick: () => map.flyTo([z.lat, z.lon], 15, { duration: 0.6 }) },
          h('b', {}, z.name), h('small', {}, `${z.kind} · radius ${fmtDist(z.radiusM)}`)),
        h('div', { class: 'actions' }, iconButton('trash', `Delete ${z.name}`, async () => {
          const used = s.rules.filter((r) => r.zoneId === z.id).length;
          if (used && !(await ask({ title: `Delete “${z.name}”?`, body: `${used} alert${used === 1 ? '' : 's'} that use this zone will be deleted too.`, confirm: 'Delete zone', danger: true }))) return;
          call('entity:delete', { collection: 'zones', id: z.id });
        }, 'danger'))))
    : [empty('No zones yet.')]));
}

export function render() {
  if (app.onMeFix) app.onMeFix();
  $('#searchInput').placeholder = app.state.settings.privacy.placeSearch ? 'Place, address, or “lat, lon”' : 'Paste coordinates as “lat, lon”';
  lastSig = simSignature(app.state.sim);
  renderLayers();
  renderMe();
  renderLists();
  renderTransport();
  renderStatus();
  renderMarker();
}

export function shown() {
  setTimeout(() => map.invalidateSize(), 0);
}

export function init() {
  map = L.map('map', { zoomControl: false, attributionControl: true }).setView([20, 0], 2);
  L.control.zoom({ position: 'bottomleft' }).addTo(map);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    className: 'tiles-dark',
    attribution: '&copy; OpenStreetMap contributors',
  }).addTo(map);
  for (const name of ['zones', 'routes', 'places', 'me', 'contacts', 'draft']) layer[name] = L.layerGroup().addTo(map);

  let centreOnFix = false;
  $('#meBtn').addEventListener('click', async () => {
    const me = app.state.me;
    if (!me.enabled) {
      centreOnFix = true;
      await call('settings:save', { privacy: { myLocation: true } }).catch(() => {});
    } else if (me.fix) {
      map.flyTo([me.fix.lat, me.fix.lon], Math.max(map.getZoom(), 14), { duration: 0.6 });
    } else {
      if (me.error) toast(me.error.message, true);
      call('me:refresh').catch(() => {});
    }
  });
  app.onMeFix = () => {
    if (centreOnFix && app.state.me.fix) {
      centreOnFix = false;
      map.flyTo([app.state.me.fix.lat, app.state.me.fix.lon], 14, { duration: 0.6 });
    } else if (centreOnFix && app.state.me.error) {
      centreOnFix = false;
      toast(app.state.me.error.message, true);
    }
  };

  const first = app.state.profiles[0];
  if (first) map.setView([first.lat, first.lon], 13);

  app.focusMap = (lat, lon) => {
    setTimeout(() => { map.invalidateSize(); map.flyTo([lat, lon], Math.max(map.getZoom(), 14), { duration: 0.6 }); }, 0);
  };

  map.on('click', (e) => {
    if (drawing) {
      draft.push({ lat: e.latlng.lat, lon: e.latlng.lng });
      renderDraft();
    } else {
      setPin(e.latlng.lat, e.latlng.lng);
    }
  });
  for (const id of ['#pinLat', '#pinLon']) {
    $(id).addEventListener('change', () => {
      const p = getPin();
      if (p) setPin(p.lat, p.lon, { pan: true, fill: false });
      else renderTransport();
    });
  }

  $('#searchBtn').append(icon('search'));
  $('#searchForm').addEventListener('submit', (e) => { e.preventDefault(); runSearch(); });
  $('#searchInput').addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#searchResults').hidden = true; });

  let speedTimer = null;
  $('#speedRange').addEventListener('input', (e) => {
    $('#speedOut').textContent = `${e.target.value} km/h`;
    clearTimeout(speedTimer);
    speedTimer = setTimeout(() => call('sim:speed', { speedKmh: Number(e.target.value) }).catch(() => {}), 120);
  });

  for (const b of $$('#mapTabs button')) {
    b.addEventListener('click', () => {
      for (const x of $$('#mapTabs button')) { x.classList.toggle('active', x === b); x.setAttribute('aria-selected', x === b); }
      for (const t of $$('#dock .tab')) t.classList.toggle('active', t.dataset.tab === b.dataset.tab);
    });
  }

  $('#placeSave').addEventListener('click', async (e) => {
    const p = needPin();
    if (!p) return;
    await busy(e.currentTarget, () => call('entity:save', { collection: 'profiles', item: { name: $('#placeName').value, ...p } }));
    $('#placeName').value = '';
  });

  const setDrawing = (on) => {
    drawing = on;
    $('#routeDraw').classList.toggle('on', on);
    $('#routeDraw').textContent = on ? 'Finish drawing' : 'Draw';
    map.getContainer().style.cursor = on ? 'crosshair' : '';
    renderDraft();
  };
  $('#routeDraw').addEventListener('click', () => setDrawing(!drawing));
  $('#routeUndo').addEventListener('click', () => { draft.pop(); renderDraft(); });
  $('#routeSave').addEventListener('click', async (e) => {
    await busy(e.currentTarget, async () => {
      await call('entity:save', { collection: 'routes', item: { name: $('#routeName').value, points: draft, speedKmh: Number($('#routeSpeed').value), loop: $('#routeLoop').checked } });
      draft = [];
      $('#routeName').value = '';
      setDrawing(false);
    });
  });

  $('#zoneKind').addEventListener('change', () => {
    const kind = $('#zoneKind').value;
    if (kind !== 'custom' && !$('#zoneName').value.trim()) $('#zoneName').value = kind[0].toUpperCase() + kind.slice(1);
  });
  $('#zoneSave').addEventListener('click', async (e) => {
    const p = needPin();
    if (!p) return;
    await busy(e.currentTarget, () => call('entity:save', { collection: 'zones', item: { name: $('#zoneName').value, kind: $('#zoneKind').value, radiusM: Number($('#zoneRadius').value), ...p } }));
    $('#zoneName').value = '';
  });

  renderDraft();
}
