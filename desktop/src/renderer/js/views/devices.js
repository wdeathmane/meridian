// Devices: what is connected, how far along each device is toward simulation, and what is supported.
import { $, h, call, busy, toast, icon, clock } from '../dom.js';
import { app, devices, deviceName, blockers, isReady, setTarget } from '../controller.js';

const root = () => $('#view-devices');
let selected = null;

export function init() {}
export function shown() {
  call('devices:refresh', null, { quiet: true }).catch(() => {});
}

/**
 * Five separate facts, in the order they have to become true. Nothing is lit unless the bridge reported it:
 * connected -> trusted -> Developer Mode -> developer session -> simulating.
 */
function chain(d) {
  const sim = app.state.sim || {};
  const simulating = sim.active && sim.target === d.udid && sim.applied;
  const stages = [
    { name: 'Connected', lit: true, text: d.connections.join(' + ') },
    { name: 'Trusted', lit: d.paired, text: d.paired ? 'This computer is trusted' : 'Not trusted yet' },
    { name: 'Developer Mode', lit: d.paired && d.developerMode !== false, text: !d.paired ? 'Unknown until trusted' : d.developerMode === false ? 'Off on the device' : d.developerMode ? 'On' : 'Not required on this iOS' },
    { name: 'Developer session', lit: !!d.session, text: d.session ? 'Open' : 'Opens when you simulate' },
    { name: 'Simulating', lit: simulating, device: true, text: simulating ? 'Device reports a simulated location' : 'Reporting real GPS' },
  ];
  const next = stages.findIndex((s) => !s.lit);
  return h('div', { class: 'chain' }, stages.map((s, i) =>
    h('div', { class: `stage${s.lit ? ' lit' : ''}${s.device && s.lit ? ' device' : ''}${i === next ? ' next' : ''}` }, h('b', {}, s.name), s.text)));
}

function detail(d) {
  const need = blockers(d);
  const ready = isReady(d);
  const sim = app.state.sim || {};
  return h('div', { class: 'cell' },
    h('header', {}, h('h3', {}, deviceName(d)),
      h('span', { class: `tag ${ready ? 'ok' : ''}` }, ready ? 'Ready to simulate' : 'Not ready')),
    chain(d),
    need.length ? h('div', { class: 'status' }, h('div', {}, h('b', { style: 'color:var(--ice);font-weight:500' }, 'Next step: '), need[0], '.'),
      d.developerMode === false ? h('div', {}, 'On the device: Settings › Privacy & Security › Developer Mode. The device restarts once.') : null,
      d.error ? h('div', {}, `The device reported: ${d.error}`) : null) : null,
    h('dl', { class: 'facts' },
      h('dt', {}, 'Model'), h('dd', {}, d.model || 'Unknown until trusted'),
      h('dt', {}, 'iOS'), h('dd', {}, d.osVersion || 'Unknown until trusted'),
      h('dt', {}, 'Connection'), h('dd', {}, d.connections.join(' + ')),
      h('dt', {}, 'Method'), h('dd', {}, !d.osVersion ? 'Determined once the device is trusted' : d.needsTunnel ? 'Developer tunnel (iOS 17 and later)' : 'Developer service over USB (iOS 16 and earlier)'),
      h('dt', {}, 'Identifier'), h('dd', { class: 'mono' }, d.udid)),
    h('div', { class: 'row' },
      !d.paired ? h('button', { class: 'primary', onclick: (e) => busy(e.currentTarget, async () => {
        toast('Unlock the device and tap Trust when it asks.');
        await call('devices:pair', { udid: d.udid });
      }) }, 'Trust this computer') : null,
      ready && !(sim.active && sim.target === d.udid) ? h('button', { class: 'primary', onclick: () => { setTarget(d.udid); app.show('map'); toast(`${deviceName(d)} is now the simulation target.`); } }, 'Use as simulation target') : null,
      sim.active && sim.target === d.udid ? h('button', { onclick: (e) => busy(e.currentTarget, () => call('sim:stop')) }, icon('stop'), 'Stop and restore real GPS') : null));
}

function list() {
  const snap = app.state.devices;
  const all = devices();
  if (!all.some((d) => d.udid === selected)) selected = all[0] ? all[0].udid : null;
  let emptyText = 'No iPhone or iPad detected. Connect one by USB and unlock it.';
  if (!app.state.system.bridgeInstalled) emptyText = 'The device bridge is not installed. See “Device bridge” in the README.';
  else if (snap.error) emptyText = snap.error.message;
  else if (!snap.checkedAt) emptyText = 'Looking for devices…';
  return h('div', { class: 'cell' },
    h('header', {}, h('h2', {}, `Connected · ${all.length}`),
      h('button', { class: 'quiet', onclick: (e) => busy(e.currentTarget, () => call('devices:refresh')) }, icon('refresh'), 'Refresh')),
    all.length
      ? h('div', {}, all.map((d) => h('button', { class: `device-pick${d.udid === selected ? ' sel' : ''}`, 'aria-pressed': d.udid === selected, onclick: () => { selected = d.udid; render(); } },
          h('i', { class: `lamp ${isReady(d) ? 'ok' : 'busy'}` }),
          h('div', {}, h('b', {}, deviceName(d)), h('small', {}, [d.osVersion && `iOS ${d.osVersion}`, d.connections.join(' + ')].filter(Boolean).join(' · '))))))
      : h('p', { class: 'empty' }, emptyText),
    h('p', { class: 'hint' }, snap.checkedAt ? `Last checked ${clock(snap.checkedAt)}${app.state.settings.devices.autoDetect ? ' · detecting automatically' : ' · automatic detection is off'}` : ''));
}

function compatibility() {
  const row = (a, b, c) => h('tr', {}, h('td', {}, a), h('td', {}, b), h('td', {}, c));
  return h('div', { class: 'cell' },
    h('header', {}, h('h2', {}, 'Compatibility')),
    h('table', { class: 'matrix' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Device'), h('th', {}, 'How Meridian reaches it'), h('th', {}, 'Requirements'))),
      h('tbody', {},
        row('iOS 17.4 and later, USB', 'Developer tunnel opened inside Meridian', 'Developer Mode. No administrator rights.'),
        row('iOS 17.0 – 17.3, USB', 'Developer tunnel, with the administrator service as fallback', 'Developer Mode. May need the fallback service.'),
        row('iOS 16 and earlier, USB', 'Developer service directly', 'Developer Mode on iOS 16; a developer disk image is mounted automatically.'),
        row('Any, Wi-Fi only', 'Experimental; off unless enabled in Settings', '“Show this iPhone when on Wi-Fi” in Apple Devices. Drops when the phone locks.'))),
    h('div', { class: 'prose' },
      h('p', {}, h('b', {}, 'Tested status. '), 'Setting, moving and clearing a location has been confirmed on an iPhone 16 with iOS 26.7.1 over USB. Other iOS versions and Wi-Fi have not been tried. Every state shown on this page comes from the device itself; nothing is assumed.'),
      h('p', {}, h('b', {}, 'On-device tools. '), 'Apps such as LocalDevVPN-based simulators run on the iPhone itself: a local VPN loops the phone back to its own developer service. That VPN only carries the connection; it does not change the location. Meridian reaches the same developer service from Windows over the cable, so it needs no VPN and nothing installed on the phone.')),
    h('div', { class: 'row' },
      h('button', { disabled: app.state.devices.tunneldRunning || !app.state.system.bridgeInstalled, onclick: (e) => busy(e.currentTarget, async () => {
        const r = await call('devices:tunnel');
        toast(r.started ? 'Approve the Windows prompt. The service appears here within a few seconds.' : `Run this in a terminal: ${r.command}`);
      }) }, app.state.devices.tunneldRunning ? 'Fallback tunnel service is running' : 'Start fallback tunnel service (administrator)')));
}

function otherApps() {
  return h('div', { class: 'cell' },
    h('header', {}, h('h2', {}, 'What other apps see')),
    h('div', { class: 'prose' },
      h('p', {}, h('b', {}, 'Every app on the device. '), 'Device-level simulation changes what iOS reports, so Maps, Weather, Find My, Snapchat and anything else on that device receive the simulated position while it is active.'),
      h('p', {}, h('b', {}, 'Find My and Snap Map. '), 'Meridian has no connection to either service and never signs in to them. If you share your location there, the people you share with see the simulated position. Not verified on a device here; other tools using the same developer service report this behaviour.'),
      h('p', {}, h('b', {}, 'Not guaranteed. '), 'Some apps also look at Wi-Fi, IP address, cell towers or cached history and may reject or ignore a simulated location. Some services prohibit simulated locations in their terms.'),
      h('p', {}, h('b', {}, 'Always restore. '), 'Stop the simulation before relying on navigation, emergency or safety features. Stopping, or restarting the device, returns it to real GPS.')));
}

export function render() {
  const d = devices().find((x) => x.udid === selected) || devices()[0];
  root().replaceChildren(
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Devices'), h('p', { class: 'sub' }, 'Connected, authorised and simulating are three different things. Each is shown separately.'))),
    h('div', { class: 'console devices-grid' },
      list(),
      d ? detail(d) : h('div', { class: 'cell' },
        h('header', {}, h('h2', {}, 'Getting a device ready')),
        h('div', { class: 'prose' },
          h('p', {}, h('b', {}, '1. Connect. '), 'Plug the iPhone or iPad in with a data cable and unlock it. Apple’s “Apple Devices” app (or iTunes) must be installed for the USB driver.'),
          h('p', {}, h('b', {}, '2. Trust. '), 'Press “Trust this computer” here, then tap Trust on the device.'),
          h('p', {}, h('b', {}, '3. Developer Mode. '), 'On the device: Settings › Privacy & Security › Developer Mode. The device restarts once.'),
          h('p', {}, h('b', {}, '4. Simulate. '), 'Choose the device as the target on the Map.')))),
    h('div', { class: 'console', style: 'grid-template-columns:1.2fr 1fr' }, compatibility(), otherApps()));
}

export const renderSim = (() => {
  let last = '';
  return () => {
    const s = app.state.sim || {};
    const sig = [s.phase, s.target, s.applied].join('|');
    if (sig !== last) { last = sig; render(); }
  };
})();
