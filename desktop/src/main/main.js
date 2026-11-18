'use strict';
/** Application lifecycle and wiring. Feature logic lives in the modules required below. */
const { app, BrowserWindow, Notification, net, safeStorage, shell } = require('electron');
const path = require('path');

const P = require('../core/protocol');
const { RuleEngine, inQuietHours } = require('../core/rules');
const { Store } = require('./store');
const { DeviceBridge } = require('./bridge');
const { DeviceMonitor } = require('./deviceMonitor');
const { DiagnosticLog } = require('./logger');
const { Geocoder } = require('./geocoder');
const { HostLocation } = require('./hostLocation');
const { Simulation } = require('./simulation');
const { SyncServer, lanAddress } = require('./syncServer');
const { registerIpc } = require('./ipc');

if (process.env.MERIDIAN_DATA_DIR) app.setPath('userData', path.resolve(process.env.MERIDIAN_DATA_DIR));
if (!app.requestSingleInstanceLock()) app.quit();

const BRIDGE_DIR = path.resolve(__dirname, '..', '..', '..', 'bridge');

/** Everything the IPC layer needs, in one place. */
const ctx = {
  win: null,
  store: null,
  bridge: null,
  monitor: null,
  sim: null,
  sync: null,
  diag: null,
  geocoder: null,
  host: null,
  engine: new RuleEngine(),
  simStatus: null,
  publicState,
  pushState,
  log,
  setSync,
  removeContact,
};

let pushTimer = null;

function publicState() {
  const d = ctx.store.data;
  return {
    profiles: d.profiles,
    routes: d.routes,
    zones: d.zones,
    rules: d.rules,
    settings: d.settings,
    log: d.log,
    contacts: d.contacts.map((c) => ({
      id: c.id,
      name: c.name,
      pairedAt: c.pairedAt,
      notify: c.notify,
      self: !!c.self,
      sharing: c.sharing,
      last: c.last,
      online: ctx.sync.isOnline(c.id),
      fingerprint: P.fingerprint(P.unb64(c.pub)),
    })),
    sync: {
      running: ctx.sync.running,
      port: ctx.sync.port,
      host: lanAddress(),
      fingerprint: P.fingerprint(P.unb64(d.identity.pub)),
    },
    devices: ctx.monitor.snapshot,
    me: ctx.host.snapshot,
    system: {
      storageEncrypted: ctx.store.encrypted,
      bridgeInstalled: ctx.bridge.installed,
      platform: process.platform,
      version: app.getVersion(),
    },
    sim: ctx.simStatus,
  };
}

function send(channel, payload) {
  if (ctx.win && !ctx.win.isDestroyed()) ctx.win.webContents.send(channel, payload);
}

function pushState() {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => send('state', publicState()), 60);
}

/** User-facing activity log (encrypted). */
function log(kind, message) {
  ctx.store.log(kind, message);
  pushState();
}

function notify(title, body) {
  if (Notification.isSupported()) new Notification({ title, body }).show();
}

// ---------- companion sync ----------

function removeContact(contactId) {
  const d = ctx.store.data;
  d.contacts = d.contacts.filter((c) => c.id !== contactId);
  d.rules = d.rules.filter((r) => r.contactId !== contactId);
  ctx.engine.forgetContact(contactId);
  ctx.store.save();
}

function transparencyFor(contactId) {
  const d = ctx.store.data;
  return d.rules
    .filter((r) => r.enabled && (r.contactId === '*' || r.contactId === contactId))
    .map((r) => {
      const zone = d.zones.find((z) => z.id === r.zoneId);
      return zone ? { type: r.type, zone: zone.name, radiusM: r.type === 'enter' || r.type === 'leave' ? zone.radiusM : r.radiusM } : null;
    })
    .filter(Boolean);
}

async function setSync(enabled) {
  const { sync, store } = ctx;
  if (enabled && !sync.running) {
    await sync.start(store.data.settings.syncPort);
    store.log('sync', `Companion sync listening on ${lanAddress()}:${sync.port} (local network only)`);
    ctx.diag.write('info', 'sync', 'started', { port: sync.port });
  } else if (!enabled && sync.running) {
    await sync.stop();
    store.log('sync', 'Companion sync stopped');
    ctx.diag.write('info', 'sync', 'stopped');
  }
  store.data.settings.syncEnabled = enabled;
  store.save();
  pushState();
}

function wireSync() {
  const { sync, store, engine } = ctx;
  const find = (id) => store.data.contacts.find((c) => c.id === id);

  sync.on('paired', (c) => {
    store.data.contacts.push({ ...c, pairedAt: Date.now(), notify: true, sharing: false, last: null });
    log('consent', `${c.name} paired this desktop from their device and can now choose to share their location`);
  });
  sync.on('presence', () => pushState());

  sync.on('fix', (contactId, fix) => {
    const contact = find(contactId);
    if (!contact) return;
    if (!contact.sharing) {
      contact.sharing = true;
      store.log('consent', `${contact.name} started sharing their location`);
    }
    contact.last = fix;
    for (const ev of engine.evaluate({ rules: store.data.rules, zones: store.data.zones, contact, fix })) {
      const quiet = inQuietHours(store.data.settings.quietHours);
      const muted = !contact.notify || quiet;
      store.log('alert', ev.message + (muted ? (quiet ? ' (quiet hours: not shown)' : ' (muted for this contact)') : ''));
      if (!muted) notify('Meridian', ev.message);
    }
    store.save();
    pushState();
  });

  sync.on('sharing', (contactId, enabled) => {
    const contact = find(contactId);
    if (!contact || contact.sharing === enabled) return;
    contact.sharing = enabled;
    if (!enabled) {
      contact.last = null; // paused means we keep nothing
      engine.forgetContact(contactId);
    }
    log('consent', `${contact.name} ${enabled ? 'resumed' : 'paused'} location sharing`);
  });

  sync.on('revoked', (contactId) => {
    const contact = find(contactId);
    if (!contact) return;
    removeContact(contactId);
    log('consent', `${contact.name} withdrew consent; their data was deleted from this desktop`);
  });

  sync.on('error', (e) => {
    log('error', `Sync server: ${e.message}`);
    ctx.diag.write('error', 'sync', 'server-error', { message: e.message });
  });
}

// ---------- devices ----------

function wireDevices() {
  const { monitor, store, sim } = ctx;
  const label = (d) => d.name || d.model || 'Apple device';

  monitor.on('change', async (now, before) => {
    const had = new Map(before.devices.map((d) => [d.udid, d]));
    const has = new Map(now.devices.map((d) => [d.udid, d]));
    for (const [udid, d] of has) {
      if (!had.has(udid)) {
        store.log('device', `${label(d)} connected (${d.connections.join(' + ')})`);
        ctx.diag.write('info', 'devices', 'connected', { os: d.osVersion, connections: d.connections, paired: d.paired });
      }
    }
    for (const [udid, d] of had) {
      if (!has.has(udid)) {
        store.log('device', `${label(d)} disconnected`);
        ctx.diag.write('info', 'devices', 'disconnected');
      }
    }
    if (now.error && (!before.error || before.error.code !== now.error.code)) {
      ctx.diag.write('warn', 'devices', 'unavailable', now.error);
    }
    pushState();

    // A previous run ended without confirming the device was put back on real GPS: do it now.
    const pending = store.data.pendingClear;
    const device = pending && has.get(pending);
    if (device && device.paired && sim.status.phase === 'idle') {
      store.data.pendingClear = null;
      store.save();
      try {
        await ctx.bridge.request('clear', { udid: pending });
        log('simulation', `Cleared a simulated location left on ${label(device)} by an earlier session`);
      } catch (e) {
        log('error', `${label(device)} may still report a simulated location from an earlier session (${e.message}). Restarting the device clears it.`);
      }
    }
  });
}

function applyDeviceSettings() {
  if (ctx.store.data.settings.devices.autoDetect) ctx.monitor.start();
  else ctx.monitor.stop();
  ctx.host.setEnabled(ctx.store.data.settings.privacy.myLocation);
}
ctx.applyDeviceSettings = applyDeviceSettings;

// ---------- lifecycle ----------

function createWindow() {
  const win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1040,
    minHeight: 680,
    backgroundColor: '#05060a',
    title: 'Meridian',
    show: false,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: '#8a93a8', height: 44 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  ctx.win = win;
  win.removeMenu();
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

app.whenReady().then(async () => {
  app.setAppUserModelId('app.meridian.desktop');
  const store = (ctx.store = new Store(path.join(app.getPath('userData'), 'meridian.dat'), safeStorage));
  store.load();
  if (!store.data.identity) {
    const k = P.generateKeyPair();
    store.data.identity = { pub: P.b64(k.pub), priv: P.b64(k.priv) };
    store.flush();
  }

  ctx.diag = new DiagnosticLog({
    dir: path.join(app.getPath('userData'), 'logs'),
    isEnabled: () => store.data.settings.diagnostics.fileLog,
  });
  ctx.diag.write('info', 'app', 'started', { version: app.getVersion(), platform: process.platform });

  ctx.geocoder = new Geocoder({ fetch: (url, init) => net.fetch(url, init), userAgent: `Meridian/${app.getVersion()} (desktop app)` });
  ctx.host = new HostLocation({ onChange: () => pushState() });
  ctx.bridge = new DeviceBridge(BRIDGE_DIR);
  ctx.monitor = new DeviceMonitor({ bridge: ctx.bridge });

  let lastPhase = 'idle';
  ctx.sim = new Simulation({
    bridge: ctx.bridge,
    log,
    onUpdate: (status) => {
      ctx.simStatus = status;
      send('sim', status);
      // Remember which device we changed, so an unclean exit can be repaired next launch.
      const pending = status.phase !== 'idle' && status.target !== 'virtual' ? status.target : null;
      if (pending !== store.data.pendingClear && (pending || !status.error)) {
        store.data.pendingClear = pending;
        store.save();
      }
      if (status.phase !== lastPhase) {
        ctx.diag.write(status.error ? 'warn' : 'info', 'simulation', `phase:${status.phase}`, {
          mode: status.mode, device: status.target !== 'virtual', transport: status.transport, error: status.error,
        });
        lastPhase = status.phase;
        ctx.monitor.refresh().then(pushState); // session state on the Devices page follows immediately
      }
    },
  });
  ctx.simStatus = { ...ctx.sim.status };

  ctx.sync = new SyncServer({
    identity: { pub: P.unb64(store.data.identity.pub), priv: P.unb64(store.data.identity.priv) },
    getContacts: () => store.data.contacts,
    getTransparency: transparencyFor,
  });

  wireSync();
  wireDevices();
  registerIpc(ctx);
  createWindow();
  applyDeviceSettings();

  if (store.data.settings.syncEnabled) {
    setSync(true).catch((e) => {
      store.data.settings.syncEnabled = false;
      log('error', `Could not start companion sync: ${e.message}`);
    });
  }
});

app.on('second-instance', () => {
  if (!ctx.win) return;
  if (ctx.win.isMinimized()) ctx.win.restore();
  ctx.win.focus();
});

let quitting = false;
app.on('will-quit', (e) => {
  if (quitting || !ctx.store) return;
  quitting = true;
  e.preventDefault();
  (async () => {
    ctx.monitor.stop();
    ctx.host.setEnabled(false);
    try { await ctx.sim.stop(); } catch { /* ignore */ }
    try { await ctx.bridge.shutdown(); } catch { /* ignore */ }
    try { await ctx.sync.stop(); } catch { /* ignore */ }
    try { ctx.store.flush(); } catch { /* ignore */ }
    ctx.diag.write('info', 'app', 'stopped');
    app.exit(0);
  })();
});

app.on('window-all-closed', () => app.quit());
