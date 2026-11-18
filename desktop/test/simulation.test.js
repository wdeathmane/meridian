'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const geo = require('../src/core/geo');
const { Simulation, KEEPALIVE_MS, GIVE_UP_MS } = require('../src/main/simulation');

/** A simulation with a fake clock and a scriptable bridge; ticks are driven by hand. */
function harness() {
  const t = { now: 1_000_000 };
  const calls = [];
  const bridge = {
    fail: false,
    async request(cmd, args) {
      calls.push({ cmd, ...args });
      if (this.fail && cmd === 'set') throw new Error('device unplugged');
      return cmd === 'set' ? { applied: true, transport: 'dvt-userspace' } : { cleared: true };
    },
  };
  const logs = [];
  const sim = new Simulation({ bridge, onUpdate: () => {}, log: (k, m) => logs.push([k, m]), now: () => t.now });
  sim._startLoop = function () { this.lastTick = this.now(); this.failingSince = 0; }; // no real timer
  const advance = async (ms) => { t.now += ms; await sim._tick(); };
  return { sim, bridge, calls, logs, advance };
}

const A = { lat: 0, lon: 0 };
const B = geo.destination(A, 0, 1000);
const ROUTE = { id: 'r', name: 'Test', points: [A, B], speedKmh: 36, loop: false }; // 10 m/s

test('preview never touches the bridge', async () => {
  const { sim, calls } = harness();
  await sim.setStatic({ target: 'virtual', lat: 1, lon: 2 });
  assert.equal(sim.status.phase, 'running');
  assert.equal(sim.status.applied, false);
  await sim.stop();
  assert.deepEqual(calls, []);
});

test('route: pause holds position, resume continues without a jump, speed changes live', async () => {
  const { sim, advance } = harness();
  await sim.playRoute({ target: 'virtual', route: ROUTE });
  await advance(10_000);
  assert.ok(Math.abs(geo.distance(A, sim.status.position) - 100) < 1);

  sim.pause();
  const held = { ...sim.status.position };
  await advance(60_000);
  assert.deepEqual(sim.status.position, held);
  assert.equal(sim.status.phase, 'paused');

  sim.resume();
  await advance(1_000);
  assert.ok(Math.abs(geo.distance(A, sim.status.position) - 110) < 1, 'paused time is not counted');

  sim.setSpeed(72); // 20 m/s
  await advance(1_000);
  assert.ok(Math.abs(geo.distance(A, sim.status.position) - 130) < 1);
});

test('route finishes and holds the final position', async () => {
  const { sim, advance } = harness();
  await sim.playRoute({ target: 'virtual', route: ROUTE });
  await advance(200_000);
  assert.equal(sim.status.mode, 'static');
  assert.equal(sim.status.phase, 'running');
  assert.ok(geo.distance(B, sim.status.position) < 0.01);
});

test('device: applied only after acknowledgement; keepalive re-sends; stop clears', async () => {
  const { sim, calls, advance } = harness();
  await sim.setStatic({ target: 'UDID1', targetName: 'Phone', lat: 1, lon: 2 });
  assert.equal(sim.status.applied, true);
  assert.equal(sim.status.transport, 'dvt-userspace');
  assert.equal(calls.filter((c) => c.cmd === 'set').length, 1);

  await advance(1_000);
  assert.equal(calls.filter((c) => c.cmd === 'set').length, 1, 'no chatter between keepalives');
  await advance(KEEPALIVE_MS);
  assert.equal(calls.filter((c) => c.cmd === 'set').length, 2);

  await sim.stop();
  assert.deepEqual(calls.at(-1), { cmd: 'clear', udid: 'UDID1' });
  assert.equal(sim.status.phase, 'idle');
});

test('device: a failed start reports the error and claims nothing', async () => {
  const { sim, bridge } = harness();
  bridge.fail = true;
  await assert.rejects(sim.setStatic({ target: 'UDID1', lat: 1, lon: 2 }), /unplugged/);
  assert.equal(sim.status.phase, 'idle');
  assert.equal(sim.status.applied, false);
  assert.match(sim.status.error, /unplugged/);
});

test('device: lost session -> recovering -> restored; gives up honestly if it never returns', async () => {
  const { sim, bridge, advance } = harness();
  await sim.setStatic({ target: 'UDID1', targetName: 'Phone', lat: 1, lon: 2 });

  bridge.fail = true;
  await advance(KEEPALIVE_MS);
  assert.equal(sim.status.phase, 'recovering');
  assert.equal(sim.status.applied, false);

  bridge.fail = false;
  await advance(4_000);
  assert.equal(sim.status.phase, 'running');
  assert.equal(sim.status.applied, true);
  assert.equal(sim.status.error, null);

  bridge.fail = true;
  await advance(KEEPALIVE_MS);
  assert.equal(sim.status.phase, 'recovering');
  for (let i = 0; i < GIVE_UP_MS / 4000 + 2; i++) await advance(4_000);
  assert.equal(sim.status.phase, 'idle');
  assert.match(sim.status.error, /could not be reached/);
});

test('switching device targets clears the previous device first', async () => {
  const { sim, calls } = harness();
  await sim.setStatic({ target: 'UDID1', lat: 1, lon: 2 });
  await sim.setStatic({ target: 'UDID2', lat: 3, lon: 4 });
  const order = calls.map((c) => `${c.cmd}:${c.udid}`);
  assert.deepEqual(order, ['set:UDID1', 'clear:UDID1', 'set:UDID2']);
});
