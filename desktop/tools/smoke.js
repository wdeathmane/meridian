'use strict';
/**
 * End-to-end smoke test of the real app, run under Electron:
 *
 *   npx electron tools/smoke.js <output-dir>
 *
 * Boots the app against a throwaway data directory, drives the real UI, pairs a
 * companion over the real sync protocol, measures animation frame rate, and
 * saves a screenshot of every view. Exits non-zero if the renderer logged an
 * error or an expectation failed.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const outDir = path.resolve(process.argv[2] || os.tmpdir());
process.env.MERIDIAN_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'meridian-smoke-'));
fs.mkdirSync(outDir, { recursive: true });

const P = require('../src/core/protocol');
const { destination, distance } = require('../src/core/geo');
const { CompanionClient } = require('../src/core/companionClient');

const errors = [];
const notes = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

app.on('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  wc.on('console-message', (ev) => {
    if (ev.level === 'error') errors.push(`renderer: ${ev.message} (${ev.sourceId}:${ev.lineNumber})`);
  });
  wc.once('did-finish-load', async () => {
    const js = (code) => wc.executeJavaScript(code, true);
    const api = async (channel, payload) => {
      const r = await js(`meridian.invoke(${JSON.stringify(channel)}, ${JSON.stringify(payload || {})})`);
      if (!r.ok) throw new Error(`${channel}: ${r.error}`);
      return r.value;
    };
    const go = (view) => js(`document.querySelector('#nav button[data-view="${view}"]').click()`);
    const shot = async (name) => fs.writeFileSync(path.join(outDir, name), (await wc.capturePage()).toPNG());
    const expect = (cond, what) => { if (!cond) errors.push(`expectation failed: ${what}`); };
    try {
      await sleep(1500);
      await shot('0-overview-empty.png');

      // Frame rate of the starfield + UI on the Overview.
      const fps = await js(`new Promise((resolve) => { let n = 0; const t0 = performance.now();
        const tick = (t) => { n++; t - t0 < 2000 ? requestAnimationFrame(tick) : resolve(Math.round(n / ((t - t0) / 1000))); };
        requestAnimationFrame(tick); })`);
      notes.push(`overview frame rate: ${fps} fps`);
      expect(fps >= 30, `frame rate ${fps} fps`);

      // Map: pin, place, zone through the real controls.
      await go('map');
      await sleep(1800);
      await js(`(async () => {
        const set = (id, v) => { const el = document.querySelector(id); el.value = v; el.dispatchEvent(new Event('change')); };
        set('#pinLat', '51.5007'); set('#pinLon', '-0.1246');
        document.querySelector('#placeName').value = 'Westminster';
        document.querySelector('#placeSave').click();
        document.querySelector('#zoneName').value = 'Home';
        document.querySelector('#zoneRadius').value = '400';
        document.querySelector('#zoneSave').click();
      })()`);
      await api('entity:save', { collection: 'profiles', item: { name: 'Tower Bridge', lat: 51.5055, lon: -0.0754 } });
      await api('entity:save', { collection: 'routes', item: { name: 'River walk', speedKmh: 40, loop: true,
        points: [{ lat: 51.5007, lon: -0.1246 }, { lat: 51.5055, lon: -0.116 }, { lat: 51.5081, lon: -0.0977 }] } });
      await sleep(500);
      await js(`document.querySelector('[data-tab="routes"]').click(); document.querySelector('#routeList .rowi button').click()`);
      await sleep(3200);

      let s = await api('state:get');
      expect(s.profiles.length === 2 && s.zones.length === 1 && s.routes.length === 1, 'entities saved');
      expect(s.sim.phase === 'running' && s.sim.mode === 'route' && s.sim.target === 'virtual' && s.sim.progress > 0, 'preview route is running');
      expect(s.sim.applied === false, 'preview never claims to be applied to a device');
      expect(s.system.storageEncrypted, 'storage is encrypted');

      // Pause holds the position; speed changes live; resume continues.
      await api('sim:pause');
      const held = (await api('state:get')).sim.position;
      await sleep(2200);
      s = await api('state:get');
      expect(s.sim.phase === 'paused' && distance(held, s.sim.position) < 0.5, 'pause holds the position');
      await api('sim:speed', { speedKmh: 90 });
      await api('sim:resume');
      await sleep(2200);
      s = await api('state:get');
      expect(s.sim.phase === 'running' && s.sim.speedKmh === 90 && distance(held, s.sim.position) > 20, 'resume continues at the new speed');

      // A device that is not connected is refused with a real error, not a fake success.
      const refused = await js(`meridian.invoke('sim:static', { target: 'NO-SUCH-DEVICE', lat: 1, lon: 2 })`);
      expect(refused.ok === false && /no longer connected/.test(refused.error), 'unknown device is refused');
      s = await api('state:get');
      expect(s.sim.target === 'virtual' && s.sim.phase === 'running', 'a refused request leaves the running preview untouched');

      // Place search (network): tolerate being offline, but never a crash.
      const search = await js(`meridian.invoke('geo:search', { query: 'Greenwich Observatory' })`);
      notes.push(search.ok ? `place search: ${search.value.length} results` : `place search unavailable: ${search.error}`);

      // Companion: enable sync, pair with the real protocol, add an alert, walk into the zone.
      await api('sync:set', { enabled: true });
      const pairing = await api('sync:pairing');
      const parsed = P.parsePairingUri(pairing.uri);
      const client = new CompanionClient({
        host: '127.0.0.1', port: parsed.port, serverPub: parsed.serverPub,
        identity: P.generateKeyPair(), name: 'Sam (test)', pairToken: parsed.token,
      });
      const fromDesktop = [];
      client.on('message', (m) => fromDesktop.push(m));
      await client.connect();
      await api('entity:save', { collection: 'rules', item: { type: 'enter', contactId: '*', zoneId: s.zones[0].id, enabled: true } });
      const home = { lat: 51.5007, lon: -0.1246 };
      const far = destination(home, 200, 1500);
      client.sendLocation(far.lat, far.lon);
      await sleep(1100);
      const near = destination(home, 200, 120);
      client.sendLocation(near.lat, near.lon);
      await sleep(700);

      s = await api('state:get');
      expect(s.contacts.length === 1 && s.contacts[0].sharing && s.contacts[0].online, 'contact paired, online and sharing');
      expect(s.log.some((e) => e.kind === 'alert' && e.message.includes('arrived at Home')), 'arrival alert fired');
      expect(fromDesktop.some((m) => m.t === 'rules' && m.items.length === 1), 'companion was told which alerts concern it');

      // "My location": this computer's position is opt-in and either yields a fix or a clear reason why not.
      await api('settings:save', { privacy: { myLocation: true } });
      let me = null;
      for (let i = 0; i < 40 && !(me && (me.fix || me.error)); i++) { await sleep(500); me = (await api('state:get')).me; }
      expect(me.enabled && (me.fix || me.error), 'my-location resolves to a fix or an explained error');
      notes.push(me.fix ? 'my location: fix obtained from Windows' : `my location unavailable: ${me.error.code}`);
      // A paired phone can be marked as the user's own device.
      await api('contact:update', { id: s.contacts[0].id, self: true });
      s = await api('state:get');
      expect(s.contacts[0].self === true, 'contact can be marked as my own device');
      await sleep(400);
      await shot('2-map.png');
      const views = ['overview', 'profiles', 'devices', 'sharing', 'settings'];
      for (const [i, view] of views.entries()) {
        await go(view);
        await sleep(view === 'devices' || view === 'settings' ? 2500 : 700);
        await shot(`${i === 0 ? 1 : i + 2}-${view}.png`);
      }

      // Settings round-trip and starfield state.
      await api('settings:save', { appearance: { starfield: 'still' } });
      await sleep(300);
      const sky = await js(`(async () => (await import('./js/controller.js')).app.starfield.status)()`);
      expect(sky.mode === 'still' && sky.running === false, 'still starfield stops its animation loop');
      notes.push(`starfield renderer: ${sky.renderer}`);
      await api('settings:save', { appearance: { starfield: 'animated' } });

      // Narrow window: layout must reflow, not overflow.
      win.setSize(1040, 680);
      await sleep(600);
      await go('overview');
      await sleep(500);
      const overflow = await js(`document.documentElement.scrollWidth > window.innerWidth`);
      expect(!overflow, 'no horizontal overflow at the minimum window size');
      await shot('7-overview-min-size.png');

      await api('sim:stop');
      await sleep(700);
      await shot('7b-overview-your-location.png');

      // Withdrawal of consent removes the contact and its data.
      client.send({ t: 'revoke' });
      await sleep(500);
      s = await api('state:get');
      expect(s.contacts.length === 0 && s.rules.length === 1, 'revoked contact was deleted');
      await api('sim:stop');
      s = await api('state:get');
      expect(s.sim.phase === 'idle', 'stopped');
      win.setSize(1320, 860);
      await sleep(900);
      await shot('8-overview-idle.png');
    } catch (e) {
      errors.push(`smoke script: ${e.stack || e.message}`);
    }
    console.log([...notes, errors.length ? `SMOKE FAILED\n${errors.join('\n')}` : `SMOKE OK (screenshots in ${outDir})`].join('\n'));
    process.exitCode = errors.length ? 1 : 0;
    app.quit();
  });
});

require('../src/main/main.js');
