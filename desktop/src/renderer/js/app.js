// Entry point: boot, navigation, top-bar readouts, and fan-out of state to the views.
import { $, $$, h, call } from './dom.js';
import { app, devices, deviceName, isReady, describeSim, reconcileTarget, setTarget, targetOptions } from './controller.js';
import { Starfield } from './starfield.js';
import * as overview from './views/overview.js';
import * as mapview from './views/mapview.js';
import * as profiles from './views/profiles.js';
import * as devicesView from './views/devices.js';
import * as sharing from './views/sharing.js';
import * as settings from './views/settings.js';

const VIEWS = { overview, map: mapview, profiles, devices: devicesView, sharing, settings };
const ORDER = Object.keys(VIEWS);
const stars = new Starfield($('#stars'));
app.starfield = stars;

// ---------- navigation ----------
function moveIndicator() {
  const active = $('#nav button.active');
  const bar = $('.nav-indicator');
  bar.style.width = `${active.offsetWidth - 24}px`;
  bar.style.transform = `translateX(${active.offsetLeft + 12}px)`;
}

app.show = (name) => {
  if (!VIEWS[name]) return;
  app.view = name;
  for (const b of $$('#nav button')) {
    const on = b.dataset.view === name;
    b.classList.toggle('active', on);
    if (on) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  for (const v of $$('main > .view')) v.classList.toggle('active', v.dataset.view === name);
  moveIndicator();
  stars.setCovered(name === 'map'); // the map is opaque: no point drawing stars under it
  if (VIEWS[name].shown) VIEWS[name].shown();
};

for (const b of $$('#nav button')) b.addEventListener('click', () => app.show(b.dataset.view));
window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && /^[1-6]$/.test(e.key)) {
    e.preventDefault();
    app.show(ORDER[Number(e.key) - 1]);
  }
});
window.addEventListener('resize', moveIndicator);

// ---------- top-bar readouts ----------
function renderReadouts() {
  const s = app.state;
  const list = devices();
  const ready = list.find(isReady);
  const first = ready || list[0];
  const sim = describeSim(s.sim);
  $('#readouts').replaceChildren(
    h('div', { class: 'readout optional', title: 'Connected Apple device' },
      h('i', { class: `lamp ${s.devices.error ? 'bad' : ready ? 'ok' : first ? 'busy' : ''}` }),
      'Device', h('b', {}, first ? deviceName(first) : 'none')),
    h('div', { class: 'readout', title: 'Location simulation' },
      h('i', { class: `lamp ${sim.lamp}` }),
      'Simulation', h('b', {}, sim.scope ? `${sim.label} · ${sim.scope}` : sim.label))
  );
}

function renderTargets() {
  for (const sel of $$('.target-select')) {
    sel.replaceChildren(...targetOptions().map(([value, label]) => h('option', { value }, label)));
    sel.value = app.target;
    if (sel.value !== app.target) sel.value = 'virtual';
  }
}
app.onTargetChange.push(renderTargets);
document.addEventListener('change', (e) => {
  if (e.target.matches && e.target.matches('.target-select')) setTarget(e.target.value);
});

function applyAppearance() {
  const a = app.state.settings.appearance;
  document.body.classList.toggle('reduce-motion', a.reduceMotion);
  stars.configure({ mode: a.starfield, parallax: a.parallax, reduceMotion: a.reduceMotion });
}

// ---------- state fan-out ----------
// A view that holds keyboard focus in a field is not rebuilt under the user; it catches up on blur.
const dirty = new Set();
function renderView(name) {
  const root = $(`main > .view[data-view="${name}"]`);
  const focused = document.activeElement;
  if (name !== 'map' && focused && root.contains(focused) && /^(INPUT|SELECT|TEXTAREA)$/.test(focused.tagName)) {
    dirty.add(name);
    return;
  }
  dirty.delete(name);
  VIEWS[name].render();
}
document.addEventListener('focusout', () => {
  setTimeout(() => {
    for (const name of [...dirty]) renderView(name);
  }, 0);
});

function renderAll() {
  reconcileTarget();
  applyAppearance();
  renderReadouts();
  renderTargets();
  for (const name of ORDER) renderView(name);
}

window.meridian.on('state', (s) => {
  app.state = s;
  renderAll();
});
window.meridian.on('sim', (s) => {
  if (!app.state) return;
  app.state.sim = s;
  renderReadouts();
  for (const name of ORDER) if (VIEWS[name].renderSim) VIEWS[name].renderSim();
});

(async () => {
  app.state = await call('state:get');
  for (const name of ORDER) VIEWS[name].init();
  renderAll();
  app.show('overview');
  // Relative times ("3 min ago") stay fresh without any polling of the main process.
  setInterval(() => { if (!document.hidden) renderAll(); }, 30000);
})();
