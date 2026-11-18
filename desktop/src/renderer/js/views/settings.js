// Settings: appearance, device connection, privacy and data, diagnostics, and the full activity log.
import { $, h, call, busy, ask, toast } from '../dom.js';
import { app } from '../controller.js';

const root = () => $('#view-settings');
let info = null;

export function init() {}
export function shown() {
  call('diag:info', null, { quiet: true }).then((r) => { info = r; render(); }).catch(() => {});
}

const save = (patch) => call('settings:save', patch).catch(() => {});

function setting(title, help, control) {
  return h('div', { class: 'setting' }, h('b', {}, title), h('small', {}, help), control);
}
function toggle(checked, onchange, label) {
  return h('label', { class: 'switch' }, h('input', { type: 'checkbox', checked, 'aria-label': label, onchange: (e) => onchange(e.target.checked) }), h('i'));
}
function segmented(value, options, onpick, label) {
  return h('div', { class: 'seg', role: 'group', 'aria-label': label }, options.map(([v, text]) =>
    h('button', { class: v === value ? 'active' : '', 'aria-pressed': v === value, onclick: () => onpick(v) }, text)));
}

function appearance() {
  const a = app.state.settings.appearance;
  const sky = app.starfield.status;
  return h('div', { class: 'cell' },
    h('header', {}, h('h2', {}, 'Appearance')),
    setting('Starfield', `Background sky. Currently ${sky.mode === 'off' ? 'off' : `${sky.renderer}${sky.mode === 'animated' && sky.quality ? ', reduced automatically for this hardware' : ''}`}.`,
      segmented(a.starfield, [['animated', 'Animated'], ['still', 'Still'], ['off', 'Off']], (v) => save({ appearance: { starfield: v } }), 'Starfield')),
    setting('Pointer parallax', 'Stars shift slightly as the pointer moves.', toggle(a.parallax, (v) => save({ appearance: { parallax: v } }), 'Pointer parallax')),
    setting('Reduce motion', 'Turns off transitions and holds the sky still. Your system setting is also respected.', toggle(a.reduceMotion, (v) => save({ appearance: { reduceMotion: v } }), 'Reduce motion')));
}

function connection() {
  const d = app.state.settings.devices;
  return h('div', { class: 'cell' },
    h('header', {}, h('h2', {}, 'Device connection')),
    setting('Detect devices automatically', 'Checks for connected devices every few seconds. When off, use Refresh on the Devices page.', toggle(d.autoDetect, (v) => save({ devices: { autoDetect: v } }), 'Detect devices automatically')),
    setting('Allow Wi-Fi connections', 'Experimental. Lets a device that is only reachable over the local network be used as a target.', toggle(d.allowNetwork, (v) => save({ devices: { allowNetwork: v } }), 'Allow Wi-Fi connections')),
    setting('Restore on exit', 'Meridian always clears a device simulation when you stop or quit, and repairs it at next launch if it could not.', h('span', { class: 'tag ok' }, 'Always on')));
}

function privacy() {
  const p = app.state.settings.privacy;
  const { system, sync } = app.state;
  return h('div', { class: 'cell' },
    h('header', {}, h('h2', {}, 'Privacy and data')),
    setting('Place search', 'Sends the text you search for to OpenStreetMap’s Nominatim service. Coordinates you paste are never sent.', toggle(p.placeSearch, (v) => save({ privacy: { placeSearch: v } }), 'Place search')),
    setting('Show my location', app.state.me.error && p.myLocation ? app.state.me.error.message : 'Shows this computer’s position, as estimated by Windows, on the map. Kept in memory only; never saved or sent.', toggle(p.myLocation, (v) => save({ privacy: { myLocation: v } }), 'Show my location')),
    setting('Map tiles', 'Map images are downloaded from OpenStreetMap, which therefore sees which areas you view.', h('span', { class: 'tag' }, 'Required')),
    setting('Storage', system.storageEncrypted ? 'Saved places, contacts and keys are encrypted for your account on this computer.' : 'Encryption is unavailable on this system; data is stored unencrypted.', h('span', { class: `tag ${system.storageEncrypted ? 'ok' : 'bad'}` }, system.storageEncrypted ? 'Encrypted' : 'Not encrypted')),
    setting('Companion sync', sync.running ? `Listening on the local network, port ${sync.port}.` : 'Off. Managed on the Sharing page.', h('button', { onclick: () => app.show('sharing') }, 'Open Sharing')),
    setting('Erase everything', 'Deletes all places, routes, zones, contacts, keys and logs, then restarts Meridian.',
      h('button', { class: 'danger', onclick: async () => {
        if (await ask({ title: 'Erase all Meridian data?', body: 'Places, routes, zones, contacts, pairing keys and logs are deleted from this computer. Paired companions will need to pair again.\n\nThis cannot be undone.', confirm: 'Erase everything', danger: true })) call('data:erase');
      } }, 'Erase…')));
}

function diagnostics() {
  const d = app.state.settings.diagnostics;
  const rows = info
    ? [
        ['Meridian', info.app], ['Runtime', `Electron ${info.electron} · Chromium ${info.chromium}`], ['System', info.os],
        ['Device bridge', !info.bridgeInstalled ? 'Not installed' : info.bridge ? `${info.bridge.library} ${info.bridge.version || ''} · Python ${info.bridge.python}` : `Not responding: ${info.bridgeError}`],
        ['Apple device service', !info.bridge ? 'Not checked' : info.bridge.usbmux ? 'Reachable' : 'Not reachable'],
      ]
    : [];
  return h('div', { class: 'cell' },
    h('header', {}, h('h2', {}, 'Diagnostics')),
    setting('Write a diagnostic log file', 'Technical events only (connections, errors, timings). It never contains coordinates, place names or contact names.', toggle(d.fileLog, (v) => save({ diagnostics: { fileLog: v } }), 'Write a diagnostic log file')),
    setting('Log folder', info ? info.logFile : 'Loading…', h('div', { class: 'row' },
      h('button', { onclick: (e) => busy(e.currentTarget, () => call('diag:open')) }, 'Open folder'),
      h('button', { class: 'quiet', onclick: (e) => busy(e.currentTarget, async () => { await call('diag:clear'); toast('Diagnostic log deleted.'); }) }, 'Delete'))),
    info ? h('dl', { class: 'facts' }, rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])) : h('p', { class: 'empty' }, 'Loading version information…'));
}

function activityLog() {
  const log = app.state.log;
  return h('div', { class: 'cell', style: 'grid-column:1 / -1' },
    h('header', {}, h('h2', {}, `Activity log · ${log.length}`),
      h('button', { class: 'quiet danger', disabled: !log.length, onclick: async () => {
        if (await ask({ title: 'Clear the activity log?', body: 'The record of simulations, consent changes and alerts is deleted.', confirm: 'Clear log', danger: true })) call('log:clear');
      } }, 'Clear')),
    h('p', { class: 'hint' }, 'Everything Meridian does with locations and permissions is recorded here, encrypted, on this computer only.'),
    log.length
      ? h('div', { class: 'feed full log-scroll' }, log.map((e) => h('div', { class: 'entry' },
          h('time', {}, new Date(e.ts).toLocaleString()), h('span', { class: `kind ${e.kind}` }, e.kind), h('span', {}, e.message))))
      : h('p', { class: 'empty' }, 'Nothing recorded yet.'));
}

export function render() {
  root().replaceChildren(
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Settings'))),
    h('div', { class: 'console settings-grid' }, appearance(), connection(), privacy(), diagnostics(), activityLog()));
}
