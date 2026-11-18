'use strict';
/** Renderer-facing API. Every handler returns { ok, value } or { ok:false, error, code } — never throws across IPC. */
const { app, ipcMain, shell } = require('electron');
const crypto = require('crypto');
const QRCode = require('qrcode');
const { sanitizers, applySettingsPatch, text } = require('./validate');

function registerIpc(ctx) {
  const { store, sim, sync, bridge, monitor, engine } = ctx;

  const handle = (channel, fn) => {
    ipcMain.handle(channel, async (_e, payload) => {
      try {
        return { ok: true, value: await fn(payload || {}) };
      } catch (e) {
        ctx.diag.write('warn', 'ipc', channel, { code: e.code, message: e.message });
        return { ok: false, error: e.message, code: e.code };
      }
    });
  };

  handle('state:get', () => ctx.publicState());

  // ---- saved things ----
  handle('entity:save', ({ collection, item }) => {
    const clean = sanitizers(store.data)[collection];
    if (!clean) throw new Error('Unknown collection');
    const list = store.data[collection];
    const value = clean(item);
    const existing = item.id && list.find((x) => x.id === item.id);
    if (existing) Object.assign(existing, value);
    else list.push({ id: crypto.randomUUID(), ...value });
    if (existing && collection === 'rules') engine.forgetRule(existing.id);
    if (collection === 'rules' || collection === 'zones') sync.pushTransparency();
    store.save();
    ctx.pushState();
    return existing ? existing.id : list[list.length - 1].id;
  });

  handle('entity:delete', ({ collection, id }) => {
    if (!sanitizers(store.data)[collection]) throw new Error('Unknown collection');
    store.data[collection] = store.data[collection].filter((x) => x.id !== id);
    if (collection === 'zones') store.data.rules = store.data.rules.filter((r) => r.zoneId !== id);
    if (collection === 'rules') engine.forgetRule(id);
    sync.pushTransparency();
    store.save();
    ctx.pushState();
  });

  handle('settings:save', (patch) => {
    applySettingsPatch(store.data.settings, patch);
    store.save();
    ctx.applyDeviceSettings();
    ctx.pushState();
  });

  // ---- simulation ----
  const checkTarget = (target) => {
    if (target === 'virtual') return;
    const device = monitor.snapshot.devices.find((d) => d.udid === target);
    if (!device) throw Object.assign(new Error('That device is no longer connected.'), { code: 'not_connected' });
    const networkOnly = !device.connections.includes('USB');
    if (networkOnly && !store.data.settings.devices.allowNetwork) {
      throw new Error('This device is only reachable over Wi-Fi. Connect it by USB, or allow Wi-Fi connections in Settings.');
    }
  };
  handle('sim:static', (p) => {
    checkTarget(p.target);
    return sim.setStatic(p);
  });
  handle('sim:route', ({ target, targetName, routeId, speedKmh }) => {
    checkTarget(target);
    const route = store.data.routes.find((r) => r.id === routeId);
    if (!route) throw new Error('Route not found');
    return sim.playRoute({ target, targetName, route, speedKmh });
  });
  handle('sim:pause', () => sim.pause());
  handle('sim:resume', () => sim.resume());
  handle('sim:speed', ({ speedKmh }) => sim.setSpeed(speedKmh));
  handle('sim:stop', () => sim.stop());

  // ---- devices ----
  handle('devices:refresh', () => monitor.refresh());
  handle('devices:pair', async ({ udid }) => {
    const r = await bridge.request('pair', { udid });
    await monitor.refresh();
    return r;
  });
  handle('devices:tunnel', () => {
    const r = bridge.startTunnelService();
    if (r.started) ctx.log('device', 'Requested administrator approval to start the fallback developer tunnel service');
    return r;
  });

  handle('me:refresh', () => ctx.host.refresh());

  // ---- place search ----
  handle('geo:search', ({ query }) => {
    if (!store.data.settings.privacy.placeSearch) throw new Error('Place search is turned off in Settings.');
    return ctx.geocoder.search(query);
  });

  // ---- companion sync ----
  handle('sync:set', ({ enabled }) => ctx.setSync(!!enabled));
  handle('sync:pairing', async () => {
    const pairing = sync.createPairing();
    const qr = await QRCode.toDataURL(pairing.uri, { margin: 1, width: 260, color: { dark: '#05060a', light: '#e8ecf5' } });
    ctx.log('consent', 'One-time pairing code created (valid 5 minutes)');
    return { ...pairing, qr };
  });
  handle('contact:update', ({ id, name, notify, self }) => {
    const c = store.data.contacts.find((x) => x.id === id);
    if (!c) throw new Error('Contact not found');
    if (name !== undefined) c.name = text(name, 40) || c.name;
    if (notify !== undefined) c.notify = !!notify;
    if (self !== undefined) c.self = !!self;
    store.save();
    ctx.pushState();
  });
  handle('contact:remove', ({ id }) => {
    const c = store.data.contacts.find((x) => x.id === id);
    if (!c) return;
    sync.revoke(id);
    ctx.removeContact(id);
    ctx.log('consent', `Removed ${c.name}; their device was told and their data was deleted`);
  });

  // ---- logs, diagnostics, data ----
  handle('log:clear', () => {
    store.data.log = [];
    store.save();
    ctx.pushState();
  });

  handle('diag:info', async () => {
    let bridgeStatus = null;
    let bridgeError = null;
    if (bridge.installed) {
      try { bridgeStatus = await bridge.request('status'); } catch (e) { bridgeError = e.message; }
    }
    return {
      app: app.getVersion(),
      electron: process.versions.electron,
      chromium: process.versions.chrome,
      node: process.versions.node,
      os: `${process.platform} ${process.getSystemVersion()}`,
      bridgeInstalled: bridge.installed,
      bridge: bridgeStatus,
      bridgeError,
      logFile: ctx.diag.file,
    };
  });
  handle('diag:open', async () => {
    const fs = require('fs');
    fs.mkdirSync(ctx.diag.dir, { recursive: true });
    const failure = await shell.openPath(ctx.diag.dir);
    if (failure) throw new Error(failure);
  });
  handle('diag:clear', () => ctx.diag.clear());

  handle('data:erase', async () => {
    await sim.stop();
    for (const c of store.data.contacts) sync.revoke(c.id);
    await sync.stop();
    ctx.diag.clear();
    store.reset();
    app.relaunch();
    app.exit(0);
  });
}

module.exports = { registerIpc };
