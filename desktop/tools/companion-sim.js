#!/usr/bin/env node
'use strict';
/**
 * Stand-in for the iOS companion, for testing the desktop app without an iPhone.
 * It speaks the real protocol: pairs with a one-time code, then walks a short
 * loop around a start point, reporting its position.
 *
 *   node tools/companion-sim.js "<meridian://pair?...>" [name] [lat] [lon]
 *
 * Its identity is saved next to this file so later runs reconnect as the same
 * contact (the pairing link is only needed the first time).
 */
const fs = require('fs');
const path = require('path');
const P = require('../src/core/protocol');
const { destination } = require('../src/core/geo');
const { CompanionClient } = require('../src/core/companionClient');

const [uri, name = 'Test Companion', latArg, lonArg] = process.argv.slice(2);
const statePath = path.join(__dirname, `.companion-sim-${name.replace(/\W+/g, '_')}.json`);

let state = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : null;
let pairToken;
if (uri) {
  const p = P.parsePairingUri(uri);
  const identity = P.generateKeyPair();
  state = { host: p.host, port: p.port, serverPub: P.b64(p.serverPub), pub: P.b64(identity.pub), priv: P.b64(identity.priv) };
  pairToken = p.token;
} else if (!state) {
  console.error('First run needs a pairing link: node tools/companion-sim.js "<meridian://pair?...>" [name] [lat] [lon]');
  process.exit(1);
}

const start = { lat: Number(latArg) || 51.5074, lon: Number(lonArg) || -0.1278 };

(async () => {
  const client = new CompanionClient({
    host: state.host,
    port: state.port,
    serverPub: P.unb64(state.serverPub),
    identity: { pub: P.unb64(state.pub), priv: P.unb64(state.priv) },
    name,
    pairToken,
  });
  client.on('message', (m) => console.log('desktop ->', JSON.stringify(m)));
  client.on('close', (code, reason) => {
    console.log(`disconnected (${code} ${reason})`);
    process.exit(0);
  });
  const welcome = await client.connect();
  fs.writeFileSync(statePath, JSON.stringify(state));
  console.log(`connected to ${welcome.desktop} as "${name}"; walking an 800 m circle. Ctrl+C to stop.`);

  let angle = 0;
  const tick = () => {
    const p = destination(start, angle, 800);
    client.sendLocation(p.lat, p.lon, 12);
    console.log(`sent ${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`);
    angle = (angle + 12) % 360;
  };
  tick();
  setInterval(tick, 3000);
})().catch((e) => {
  console.error('failed:', e.message);
  process.exit(1);
});
