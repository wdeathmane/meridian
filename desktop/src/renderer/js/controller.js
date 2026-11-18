// Shared application state and the actions every view uses. Views never talk to each other directly.
import { ask, call } from './dom.js';

export const app = {
  /** Latest state pushed by the main process. */
  state: null,
  /** 'virtual' (preview) or a device UDID. */
  target: 'virtual',
  view: 'overview',
  /** Set by app.js / mapview.js. */
  show: () => {},
  focusMap: () => {},
  onTargetChange: [],
};

export const devices = () => (app.state ? app.state.devices.devices : []);
export const deviceName = (d) => d.name || d.model || 'Apple device';

/** What still stands between a connected device and a simulation, in order. Empty when ready. */
export function blockers(d) {
  const out = [];
  if (!d.paired) out.push('Trust this computer on the device');
  else if (d.developerMode === false) out.push('Turn on Developer Mode on the device');
  if (d.paired && !d.connections.includes('USB') && !app.state.settings.devices.allowNetwork) {
    out.push('Connect by USB (or allow Wi-Fi connections in Settings)');
  }
  return out;
}
export const isReady = (d) => blockers(d).length === 0;

export function setTarget(udid) {
  app.target = udid;
  for (const fn of app.onTargetChange) fn();
}

/** If the chosen device went away, fall back to preview rather than pointing at nothing. */
export function reconcileTarget() {
  if (app.target !== 'virtual' && !devices().some((d) => d.udid === app.target && isReady(d))) {
    const sim = app.state.sim;
    if (!(sim && sim.active && sim.target === app.target)) setTarget('virtual');
  }
}

export function targetInfo() {
  if (app.target === 'virtual') return { target: 'virtual', targetName: null };
  const d = devices().find((x) => x.udid === app.target);
  return { target: app.target, targetName: d ? deviceName(d) : 'device' };
}

export function targetOptions() {
  return [
    ['virtual', 'Preview (this app only)'],
    ...devices().filter(isReady).map((d) => [d.udid, `${deviceName(d)} (device-level)`]),
  ];
}

async function confirmDevice(t) {
  if (t.target === 'virtual') return true;
  const sim = app.state.sim;
  if (sim && sim.active && sim.target === t.target) return true; // already agreed for this session
  return ask({
    title: `Change the location ${t.targetName} reports?`,
    body:
      'Every app on that device will see the simulated location, including apps that share your location with other people.\n\n' +
      'It stays in effect until you press Stop or restart the device.',
    confirm: 'Simulate on device',
  });
}

export async function simulateAt(p) {
  const t = targetInfo();
  if (!(await confirmDevice(t))) return false;
  await call('sim:static', { ...t, lat: p.lat, lon: p.lon });
  return true;
}

export async function playRoute(routeId, speedKmh) {
  const t = targetInfo();
  if (!(await confirmDevice(t))) return false;
  await call('sim:route', { ...t, routeId, speedKmh });
  return true;
}

/** One description of the simulation state, used identically everywhere it is shown. */
export function describeSim(sim) {
  const s = sim || { phase: 'idle' };
  const onDevice = s.target && s.target !== 'virtual';
  if (s.phase === 'idle') {
    return { label: 'Idle', lamp: s.error ? 'bad' : '', scope: null, scopeClass: '', tone: s.error ? 'bad' : '', detail: s.error || 'Nothing is being simulated.' };
  }
  const label =
    s.phase === 'recovering' ? 'Reconnecting' : s.phase === 'paused' ? 'Paused' : s.mode === 'route' ? 'In transit' : 'Holding';
  if (!onDevice) {
    return { label, lamp: 'preview', scope: 'Preview', scopeClass: 'preview', tone: 'preview', detail: 'Shown only inside Meridian. No device or service is affected.' };
  }
  if (s.phase === 'recovering') {
    return {
      label, lamp: 'busy', scope: 'Device', scopeClass: 'bad', tone: 'bad',
      detail: `Lost contact with ${s.targetName}. Retrying. The device may still report the last simulated position. (${s.error})`,
    };
  }
  return {
    label, lamp: 'device', scope: 'Device-level', scopeClass: 'device', tone: 'device',
    detail: `${s.targetName} reports this position to every app on it. Apps on that device that share your location will share it with the people you share with.`,
  };
}

/** Changes only when the set of available controls should change, not on every position tick. */
export const simSignature = (s) => (s ? [s.phase, s.mode, s.target, s.routeId, !!s.error, s.applied].join('|') : 'none');
