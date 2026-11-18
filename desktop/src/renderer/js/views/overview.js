// Overview: device, session, simulation and position at a glance, plus quick profiles, diagnostics and recent activity.
import { $, h, call, busy, icon, iconButton, fmtCoord, fmtDist, clock, pathLength } from '../dom.js';
import { app, devices, deviceName, isReady, blockers, describeSim, simSignature, simulateAt, playRoute } from '../controller.js';

const root = () => $('#view-overview');
let lastSig = '';
const TRANSPORT = {
  lockdown: 'Developer service over USB',
  'dvt-userspace': 'Developer tunnel over USB (no administrator rights)',
  'dvt-userspace-network': 'Developer tunnel over Wi-Fi (experimental)',
  'dvt-tunneld': 'Developer tunnel via the administrator service',
};

export function init() {}

function cell(title, ...body) {
  return h('div', { class: 'cell' }, h('header', {}, h('h2', {}, title)), ...body);
}

function deviceCell() {
  const snap = app.state.devices;
  const list = devices();
  const d = list.find(isReady) || list[0];
  let value = 'No device';
  let sub = 'Connect an iPhone or iPad by USB and unlock it.';
  if (!app.state.system.bridgeInstalled) sub = 'The device bridge is not installed, so devices cannot be detected. See the README.';
  else if (snap.error) sub = snap.error.message;
  else if (!app.state.settings.devices.autoDetect && !snap.checkedAt) sub = 'Automatic detection is off. Open Devices and press Refresh.';
  if (d) {
    value = deviceName(d);
    const need = blockers(d);
    sub = need.length ? `Still needed: ${need[0]}.` : [d.model, d.osVersion && `iOS ${d.osVersion}`, d.connections.join(' + ')].filter(Boolean).join(' · ');
  }
  return cell('Device',
    h('div', { class: 'value' }, value),
    h('div', { class: 'sub' }, sub),
    h('div', { class: 'row' }, h('button', { onclick: () => app.show('devices') }, 'Manage devices')));
}

function sessionCell() {
  const sim = app.state.sim || {};
  const d = devices().find((x) => x.session) || null;
  const transport = (d && d.session) || (sim.active && sim.target !== 'virtual' ? sim.transport : null);
  return cell('Developer session',
    h('div', { class: 'value' }, transport ? 'Open' : 'Not open'),
    h('div', { class: 'sub' }, transport
      ? TRANSPORT[transport] || transport
      : 'A session to the device opens only while you simulate on it, and closes when you stop.'));
}

function simCell() {
  const s = app.state.sim || { phase: 'idle' };
  const d = describeSim(s);
  const controls = [];
  if (s.active) {
    if (s.mode === 'route' && s.phase === 'running') controls.push(h('button', { onclick: (e) => busy(e.currentTarget, () => call('sim:pause')) }, icon('pause'), 'Pause'));
    if (s.phase === 'paused') controls.push(h('button', { onclick: (e) => busy(e.currentTarget, () => call('sim:resume')) }, icon('play'), 'Resume'));
    controls.push(h('button', { onclick: (e) => busy(e.currentTarget, () => call('sim:stop')) }, icon('stop'), 'Stop'));
  } else {
    controls.push(h('button', { onclick: () => app.show('map') }, 'Open map'));
  }
  return cell('Simulation',
    h('div', { class: 'value' }, d.label, ' ', d.scope ? h('span', { class: `tag ${d.scopeClass}` }, d.scope) : null),
    h('div', { class: 'sub', id: 'ovSimSub' }, simSub(s, d)),
    h('div', { class: 'row' }, controls));
}

function simSub(s, d) {
  if (!s.active) return d.detail;
  if (s.phase === 'recovering') return d.detail;
  if (s.routeName && s.mode === 'route') return `Route “${s.routeName}” · ${Math.round((s.progress || 0) * 100)}% · ${s.speedKmh} km/h`;
  return s.target === 'virtual' ? 'Preview only. No device is affected.' : `Applied to ${s.targetName}.`;
}

function positionCell() {
  const s = app.state.sim || {};
  const me = app.state.me;
  const own = app.state.contacts.find((c) => c.self && c.sharing && c.last);
  if (!s.active && (own || me.enabled)) {
    // Not simulating: show where you actually are, from your own phone if it is paired, else this computer.
    const fix = own ? own.last : me.fix;
    return cell('Your location',
      h('div', { class: 'value mono' }, fix ? fmtCoord(fix) : '—'),
      h('div', { class: 'sub' }, fix
        ? `${own ? `From your phone (${own.name})` : 'From this computer (Windows location)'}${fix.acc ? ` · ±${fmtDist(fix.acc)}` : ''}`
        : me.error ? me.error.message : 'Asking Windows for this computer’s location…'),
      h('div', { class: 'row' }, fix
        ? h('button', { onclick: () => { app.show('map'); app.focusMap(fix.lat, fix.lon); } }, icon('locate'), 'Show on map')
        : h('button', { onclick: (e) => busy(e.currentTarget, () => call('me:refresh')) }, icon('refresh'), 'Try again')));
  }
  return cell('Position',
    h('div', { class: 'value mono', id: 'ovPos' }, s.active && s.position ? fmtCoord(s.position) : '—'),
    h('div', { class: 'sub' }, s.active
      ? s.target === 'virtual' ? 'Simulated, in this app only.' : 'Simulated on the device.'
      : 'Not simulating. Turn on “Show my location” on the Map to see where this computer is.'),
    h('div', { class: 'row' }, s.active && s.position
      ? h('button', { onclick: () => { app.show('map'); app.focusMap(app.state.sim.position.lat, app.state.sim.position.lon); } }, icon('locate'), 'Show on map')
      : null));
}

function quickProfiles() {
  const { profiles, routes, sim } = app.state;
  const activeRoute = sim && sim.active ? sim.routeId : null;
  const rows = [
    ...profiles.slice(0, 6).map((p) => h('div', { class: 'rowi' },
      h('div', { class: 'meta' }, h('b', {}, p.name), h('small', { class: 'mono' }, fmtCoord(p))),
      h('div', { class: 'actions' },
        iconButton('locate', `Show ${p.name} on the map`, () => { app.show('map'); app.focusMap(p.lat, p.lon); }),
        iconButton('play', `Simulate at ${p.name}`, (e) => busy(e.currentTarget, () => simulateAt(p)))))),
    ...routes.slice(0, 4).map((r) => h('div', { class: `rowi${activeRoute === r.id ? ` active${sim.target !== 'virtual' ? ' device' : ''}` : ''}` },
      h('div', { class: 'meta' }, h('b', {}, r.name), h('small', {}, `Route · ${fmtDist(pathLength(r.points))} · ${r.speedKmh} km/h`)),
      h('div', { class: 'actions' },
        iconButton('play', `Play ${r.name}`, (e) => busy(e.currentTarget, () => playRoute(r.id)))))),
  ];
  return h('div', { class: 'cell' },
    h('header', {}, h('h2', {}, 'Profiles'),
      h('button', { class: 'quiet', onclick: () => app.show('profiles') }, 'All profiles')),
    h('label', { style: 'max-width:320px' }, 'Simulate on', h('select', { class: 'target-select', 'aria-label': 'Simulation target' })),
    rows.length
      ? h('div', { class: 'rows' }, rows)
      : h('p', { class: 'empty' }, 'No saved places or routes yet. Create them on the Map.'));
}

function diagnostics() {
  const { system, devices: snap, sync } = app.state;
  const usbmuxDown = snap.error && snap.error.code === 'usbmux_unavailable';
  const check = (lamp, name, detail) => h('div', { class: 'check-row' }, h('i', { class: `lamp ${lamp}` }), h('div', {}, h('b', {}, name), ' ', h('span', {}, detail)));
  return h('div', { class: 'cell' },
    h('header', {}, h('h2', {}, 'Connection diagnostics'),
      h('button', { class: 'quiet', onclick: (e) => busy(e.currentTarget, () => call('devices:refresh')) }, icon('refresh'), 'Check now')),
    h('div', { class: 'checks' },
      check(system.bridgeInstalled ? 'ok' : 'bad', 'Device bridge', system.bridgeInstalled ? 'installed' : 'not installed; device features are unavailable'),
      check(!system.bridgeInstalled ? '' : usbmuxDown ? 'bad' : snap.checkedAt ? 'ok' : 'busy', 'Apple device service',
        !system.bridgeInstalled ? 'not checked' : usbmuxDown ? 'not reachable; install Apple Devices or iTunes' : snap.checkedAt ? `reachable, checked ${clock(snap.checkedAt)}` : 'checking'),
      check(snap.tunneldRunning ? 'ok' : '', 'Fallback tunnel service', snap.tunneldRunning ? 'running' : 'not running (only needed if the USB tunnel fails)'),
      check(sync.running ? 'ok' : '', 'Companion sync', sync.running ? `listening on ${sync.host}:${sync.port}` : 'off; nothing is listening on the network'),
      check(system.storageEncrypted ? 'ok' : 'bad', 'Storage', system.storageEncrypted ? 'encrypted for this Windows account' : 'NOT encrypted on this system')));
}

function activity() {
  const items = app.state.log.slice(0, 7);
  return h('div', { class: 'cell' },
    h('header', {}, h('h2', {}, 'Recent activity'),
      h('button', { class: 'quiet', onclick: () => app.show('settings') }, 'Full log')),
    items.length
      ? h('div', { class: 'feed' }, items.map((e) => h('div', { class: 'entry' },
          h('time', {}, clock(e.ts)), h('span', { class: `kind ${e.kind}` }, e.kind), h('span', {}, e.message))))
      : h('p', { class: 'empty' }, 'Nothing has happened yet.'));
}

export function render() {
  lastSig = simSignature(app.state.sim);
  root().replaceChildren(
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Overview'))),
    h('div', { class: 'console telemetry' }, deviceCell(), sessionCell(), simCell(), positionCell()),
    h('div', { class: 'console overview-lower' },
      quickProfiles(),
      h('div', { class: 'stack' }, diagnostics(), activity())));
  // The target <select> was just created; let the app fill it.
  for (const fn of app.onTargetChange) fn();
}

/** Position ticks: update text in place; rebuild only when the available controls change. */
export function renderSim() {
  const s = app.state.sim;
  if (simSignature(s) !== lastSig) return render();
  const pos = $('#ovPos');
  if (pos && s.position) pos.textContent = fmtCoord(s.position);
  const sub = $('#ovSimSub');
  if (sub) sub.textContent = simSub(s, describeSim(s));
}
