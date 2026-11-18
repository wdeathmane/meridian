// Profiles: manage saved places and routes, and activate one with a single action.
import { $, h, call, busy, iconButton, fmtCoord, fmtDist, fmtDuration, pathLength } from '../dom.js';
import { app, simulateAt, playRoute } from '../controller.js';

const root = () => $('#view-profiles');

export function init() {}

const near = (a, b) => Math.abs(a.lat - b.lat) < 1e-5 && Math.abs(a.lon - b.lon) < 1e-5;

function placeRow(p) {
  const sim = app.state.sim || {};
  const active = sim.active && sim.mode === 'static' && sim.position && near(sim.position, p);
  const save = (patch) => call('entity:save', { collection: 'profiles', item: { ...p, ...patch } }).catch(() => {});
  return h('div', { class: `rowi${active ? ` active${sim.target !== 'virtual' ? ' device' : ''}` : ''}` },
    h('div', { class: 'meta' },
      h('input', { class: 'name', value: p.name, maxlength: 60, 'aria-label': 'Place name', onchange: (e) => save({ name: e.target.value }) }),
      h('small', { class: 'mono' }, fmtCoord(p))),
    active ? h('span', { class: `tag ${sim.target !== 'virtual' ? 'device' : 'preview'}` }, 'Active') : null,
    h('div', { class: 'actions' },
      iconButton('play', `Simulate at ${p.name}`, (e) => busy(e.currentTarget, () => simulateAt(p))),
      iconButton('locate', `Show ${p.name} on the map`, () => { app.show('map'); app.focusMap(p.lat, p.lon); }),
      iconButton('trash', `Delete ${p.name}`, () => call('entity:delete', { collection: 'profiles', id: p.id }), 'danger')));
}

function routeRow(r) {
  const sim = app.state.sim || {};
  const active = sim.active && sim.routeId === r.id;
  const len = pathLength(r.points);
  const save = (patch) => call('entity:save', { collection: 'routes', item: { ...r, ...patch } }).catch(() => {});
  return h('div', { class: `rowi${active ? ` active${sim.target !== 'virtual' ? ' device' : ''}` : ''}` },
    h('div', { class: 'meta' },
      h('input', { class: 'name', value: r.name, maxlength: 60, 'aria-label': 'Route name', onchange: (e) => save({ name: e.target.value }) }),
      h('small', {}, `${r.points.length} waypoints · ${fmtDist(len)} · ${fmtDuration(len / (r.speedKmh / 3.6))} one way`)),
    active ? h('span', { class: `tag ${sim.target !== 'virtual' ? 'device' : 'preview'}` }, sim.phase === 'paused' ? 'Paused' : 'Active') : null,
    h('label', { class: 'num', title: 'Speed in km/h' },
      h('input', { class: 'mono', type: 'number', min: 0.5, max: 1000, step: 0.5, value: r.speedKmh, 'aria-label': `Speed of ${r.name} in km/h`, onchange: (e) => save({ speedKmh: Number(e.target.value) }) })),
    h('label', { class: 'check', title: 'Travel back and forth instead of stopping at the end' },
      h('input', { type: 'checkbox', checked: r.loop, onchange: (e) => save({ loop: e.target.checked }) }), h('i'), 'Loop'),
    h('div', { class: 'actions' },
      iconButton('play', `Play ${r.name}`, (e) => busy(e.currentTarget, () => playRoute(r.id))),
      iconButton('locate', `Show ${r.name} on the map`, () => { app.show('map'); app.focusMap(r.points[0].lat, r.points[0].lon); }),
      iconButton('trash', `Delete ${r.name}`, () => call('entity:delete', { collection: 'routes', id: r.id }), 'danger')));
}

export function render() {
  const { profiles, routes } = app.state;
  root().replaceChildren(
    h('div', { class: 'page-head' },
      h('div', {}, h('h1', {}, 'Profiles'), h('p', { class: 'sub' }, 'Saved places and routes. Activating one starts a simulation on the selected target.')),
      h('label', { style: 'max-width:280px' }, 'Simulate on', h('select', { class: 'target-select', 'aria-label': 'Simulation target' }))),
    h('div', { class: 'console profiles-grid' },
      h('div', { class: 'cell' },
        h('header', {}, h('h2', {}, `Places · ${profiles.length}`), h('button', { class: 'quiet', onclick: () => app.show('map') }, 'Add on map')),
        profiles.length ? h('div', { class: 'rows' }, profiles.map(placeRow)) : h('p', { class: 'empty' }, 'No places yet. On the Map, set the pin, name it, and save.')),
      h('div', { class: 'cell' },
        h('header', {}, h('h2', {}, `Routes · ${routes.length}`), h('button', { class: 'quiet', onclick: () => app.show('map') }, 'Draw on map')),
        routes.length ? h('div', { class: 'rows' }, routes.map(routeRow)) : h('p', { class: 'empty' }, 'No routes yet. On the Map, open Routes and press Draw.'))));
  for (const fn of app.onTargetChange) fn();
}

export const renderSim = (() => {
  let last = '';
  return () => {
    const s = app.state.sim || {};
    const sig = [s.phase, s.mode, s.routeId, s.target].join('|');
    if (sig === last) return;
    last = sig;
    // Do not rebuild rows while a name or speed is being edited; the next state push catches up.
    if (!root().contains(document.activeElement)) render();
  };
})();
