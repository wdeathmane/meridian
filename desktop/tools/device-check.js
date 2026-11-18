'use strict';
/**
 * Hardware check: drives the real app UI against a connected iPhone/iPad.
 *
 *   npx electron tools/device-check.js <output-dir> [lat] [lon]
 *
 * Needs a trusted device with Developer Mode on, connected by USB. It changes
 * the location that device reports for about a minute, then restores real GPS.
 * Uses a throwaway data directory, so your saved places are untouched.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const outDir = path.resolve(process.argv[2] || os.tmpdir());
const LAT = Number(process.argv[3]) || 51.476852;
const LON = Number(process.argv[4]) || -0.0005;
process.env.MERIDIAN_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'meridian-device-'));
fs.mkdirSync(outDir, { recursive: true });

const errors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toTimeString().slice(0, 8);
const say = (msg) => console.log(`${stamp()} ${msg}`);

app.on('browser-window-created', (_e, win) => {
  const wc = win.webContents;
  wc.on('console-message', (ev) => {
    if (ev.level === 'error') errors.push(`renderer: ${ev.message}`);
  });
  wc.once('did-finish-load', async () => {
    const js = (code) => wc.executeJavaScript(code, true);
    const state = async () => (await js(`meridian.invoke('state:get')`)).value;
    const shot = async (name) => fs.writeFileSync(path.join(outDir, name), (await wc.capturePage()).toPNG());
    const expect = (cond, what) => { say(`${cond ? 'PASS' : 'FAIL'}  ${what}`); if (!cond) errors.push(what); };
    const until = async (fn, ms, what) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const v = await fn();
        if (v) return v;
        await sleep(500);
      }
      throw new Error(`timed out waiting for ${what}`);
    };
    try {
      // 1. Auto-detection, with no manual refresh.
      const device = await until(async () => (await state()).devices.devices.find((d) => d.paired && d.developerMode !== false), 30000, 'a ready device');
      say(`detected ${device.model}, iOS ${device.osVersion}, ${device.connections.join('+')}`);
      expect(device.session === null, 'no developer session before simulating');

      // 2. Static location through the UI, including the confirmation dialog.
      await js(`document.querySelector('#nav button[data-view="map"]').click()`);
      await sleep(1200);
      await js(`(() => {
        const sel = document.querySelector('#dock .target-select');
        sel.value = ${JSON.stringify(device.udid)}; sel.dispatchEvent(new Event('change', { bubbles: true }));
        const set = (id, v) => { const el = document.querySelector(id); el.value = v; el.dispatchEvent(new Event('change')); };
        set('#pinLat', '${LAT}'); set('#pinLon', '${LON}');
        document.querySelector('#transport button.primary').click();
      })()`);
      await until(() => js(`document.querySelector('#askDialog').open`), 5000, 'the confirmation dialog');
      expect(true, 'device simulation asks for confirmation first');
      await js(`document.querySelector('#askOk').click()`);
      let s = await until(async () => { const x = await state(); return x.sim.phase !== 'idle' || x.sim.error ? x : null; }, 120000, 'the simulation to start');
      expect(s.sim.phase === 'running' && s.sim.applied === true && s.sim.target === device.udid, `device acknowledged the location (${s.sim.transport || s.sim.error})`);
      say(`HOLDING ${LAT}, ${LON} on the device for 30 s. Look at Maps on the phone now.`);
      await sleep(4000);
      s = await state();
      expect(!!s.devices.devices.find((d) => d.udid === device.udid && d.session), 'Devices page data shows an open developer session');
      await shot('device-1-holding.png');
      await sleep(Number(process.env.HOLD_MS) || 26000);

      // 3. A short route, with pause and resume, on the device.
      const dest = { lat: LAT + 0.004, lon: LON + 0.006 };
      await js(`meridian.invoke('entity:save', { collection: 'routes', item: { name: 'Device check', speedKmh: 60, loop: false,
        points: [{ lat: ${LAT}, lon: ${LON} }, { lat: ${dest.lat}, lon: ${dest.lon} }] } })`);
      await sleep(600);
      await js(`document.querySelector('#mapTabs [data-tab="routes"]').click(); document.querySelector('#routeList .rowi button[aria-label^="Play"]').click()`);
      s = await until(async () => { const x = await state(); return x.sim.mode === 'route' && x.sim.progress > 0.05 ? x : null; }, 30000, 'the route to move');
      expect(s.sim.applied && s.sim.phase === 'running', 'route is moving on the device');
      say('MOVING along a 600 m route for about 15 s.');
      await sleep(8000);
      s = await state();
      expect(s.sim.phase === 'running' && s.sim.applied, `still moving after 8 s (phase ${s.sim.phase}${s.sim.error ? `, ${s.sim.error}` : ''})`);
      await js(`document.querySelector('#transport button[aria-label="Pause route"]').click()`);
      await sleep(1500);
      const held = (await state()).sim;
      await sleep(4000);
      s = await state();
      expect(s.sim.phase === 'paused' && s.sim.progress === held.progress, 'pause holds the position on the device');
      await shot('device-2-paused.png');
      await js(`document.querySelector('#transport button[aria-label="Resume route"]').click()`);
      await sleep(5000);
      s = await state();
      expect(s.sim.progress > held.progress || s.sim.mode === 'static', 'resume continues');

      // 4. Stop through the UI: real GPS restored, session closed.
      await js(`[...document.querySelectorAll('#transport button')].at(-1).click()`);
      s = await until(async () => { const x = await state(); return x.sim.phase === 'idle' ? x : null; }, 30000, 'the simulation to stop');
      expect(!s.sim.error, `stop cleared the device${s.sim.error ? `: ${s.sim.error}` : ''}`);
      expect(s.log.some((e) => /back on real GPS/.test(e.message)), 'activity log records the restore');
      await sleep(5000);
      s = await state();
      expect(s.devices.devices.every((d) => !d.session), 'developer session is closed afterwards');
      say('RESTORED. The phone should be back at its real location.');
      await shot('device-3-restored.png');
    } catch (e) {
      errors.push(e.message);
      say(`ERROR ${e.message}`);
      try {
        const x = await state();
        say(`sim at failure: ${JSON.stringify(x.sim)}`);
        for (const entry of x.log.slice(0, 8).reverse()) say(`log: [${entry.kind}] ${entry.message}`);
        say(`transport buttons: ${await js(`[...document.querySelectorAll('#transport button')].map((b) => b.getAttribute('aria-label') || b.textContent).join(' | ')`)}`);
      } catch { /* best effort */ }
      try { await js(`meridian.invoke('sim:stop')`); } catch { /* quitting clears too */ }
    }
    console.log(errors.length ? `DEVICE CHECK FAILED\n${errors.join('\n')}` : 'DEVICE CHECK OK');
    process.exitCode = errors.length ? 1 : 0;
    app.quit();
  });
});

require('../src/main/main.js');
