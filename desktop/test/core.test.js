'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const geo = require('../src/core/geo');
const { positionAt, durationSec } = require('../src/core/route');
const { RuleEngine, inQuietHours } = require('../src/core/rules');
const P = require('../src/core/protocol');

const LONDON = { lat: 51.5074, lon: -0.1278 };
const PARIS = { lat: 48.8566, lon: 2.3522 };

test('distance London-Paris is ~344 km', () => {
  const d = geo.distance(LONDON, PARIS);
  assert.ok(Math.abs(d - 343_500) < 2_000, `got ${d}`);
});

test('destination and distance agree', () => {
  const p = geo.destination(LONDON, 90, 1000);
  assert.ok(Math.abs(geo.distance(LONDON, p) - 1000) < 0.5);
});

test('coordinate validation', () => {
  assert.equal(geo.isValidCoord({ lat: 91, lon: 0 }), false);
  assert.equal(geo.isValidCoord({ lat: 0, lon: NaN }), false);
  assert.equal(geo.isValidCoord(LONDON), true);
});

test('pointAlong walks across segments and clamps', () => {
  const a = { lat: 0, lon: 0 };
  const b = geo.destination(a, 0, 1000);
  const c = geo.destination(b, 90, 1000);
  const mid = geo.pointAlong([a, b, c], 1500);
  assert.ok(Math.abs(geo.distance(b, mid) - 500) < 1);
  assert.ok(geo.distance(c, geo.pointAlong([a, b, c], 99999)) < 0.01);
});

test('route position respects speed and finishes', () => {
  const a = { lat: 0, lon: 0 };
  const b = geo.destination(a, 0, 1000);
  const route = { points: [a, b], speedKmh: 36, loop: false }; // 10 m/s
  assert.ok(Math.abs(durationSec(route) - 100) < 0.1);
  const half = positionAt(route, 50);
  assert.ok(Math.abs(geo.distance(a, half) - 500) < 1);
  assert.equal(half.done, false);
  assert.equal(positionAt(route, 101).done, true);
});

test('looping route goes back and forth without teleporting', () => {
  const a = { lat: 0, lon: 0 };
  const b = geo.destination(a, 0, 1000);
  const route = { points: [a, b], speedKmh: 36, loop: true };
  const back = positionAt(route, 150); // 500 m into the return leg
  assert.ok(Math.abs(geo.distance(a, back) - 500) < 1);
  assert.equal(back.done, false);
});

test('quiet hours wrap midnight', () => {
  const q = { enabled: true, start: '22:00', end: '07:00' };
  assert.equal(inQuietHours(q, new Date(2026, 0, 1, 23, 0)), true);
  assert.equal(inQuietHours(q, new Date(2026, 0, 1, 6, 59)), true);
  assert.equal(inQuietHours(q, new Date(2026, 0, 1, 12, 0)), false);
  assert.equal(inQuietHours({ ...q, enabled: false }, new Date(2026, 0, 1, 23, 0)), false);
});

test('rule engine: seeds silently, then fires enter/leave with hysteresis', () => {
  const engine = new RuleEngine();
  const zone = { id: 'z', name: 'Home', lat: 0, lon: 0, radiusM: 100 };
  const contact = { id: 'c', name: 'Sam' };
  const rules = [
    { id: 'r1', enabled: true, type: 'enter', contactId: '*', zoneId: 'z' },
    { id: 'r2', enabled: true, type: 'leave', contactId: 'c', zoneId: 'z' },
    { id: 'r3', enabled: false, type: 'enter', contactId: '*', zoneId: 'z' },
  ];
  const at = (m) => ({ ...geo.destination(zone, 0, m), ts: Date.now() });
  const run = (m) => engine.evaluate({ rules, zones: [zone], contact, fix: at(m) });

  assert.deepEqual(run(500), []); // first fix only seeds state
  const enter = run(50);
  assert.equal(enter.length, 1);
  assert.equal(enter[0].type, 'enter');
  assert.equal(enter[0].message, 'Sam arrived at Home');
  assert.deepEqual(run(108), []); // inside the hysteresis margin: still "home"
  const leave = run(130);
  assert.equal(leave.length, 1);
  assert.equal(leave[0].type, 'leave');
  assert.deepEqual(run(140), []); // no repeat
});

test('rule engine: beyond and near use the rule radius; stale fixes ignored', () => {
  const engine = new RuleEngine();
  const zone = { id: 'z', name: 'School', lat: 10, lon: 10, radiusM: 100 };
  const contact = { id: 'c', name: 'Ada' };
  const rules = [
    { id: 'b', enabled: true, type: 'beyond', contactId: '*', zoneId: 'z', radiusM: 2000 },
    { id: 'n', enabled: true, type: 'near', contactId: '*', zoneId: 'z', radiusM: 500 },
  ];
  const run = (m, ts = Date.now()) =>
    engine.evaluate({ rules, zones: [zone], contact, fix: { ...geo.destination(zone, 45, m), ts } });

  run(1000);
  assert.deepEqual(run(400).map((e) => e.type), ['near']);
  assert.deepEqual(run(3000, Date.now() - 3_600_000), []); // an hour old
  assert.deepEqual(run(3000).map((e) => e.type), ['beyond']);
});

test('secure session round-trips and rejects replay and tampering', () => {
  const c = P.generateKeyPair();
  const s = P.generateKeyPair();
  const ce = P.generateKeyPair();
  const se = P.generateKeyPair();
  const ck = P.deriveSessionKeys(P.dh(ce.priv, s.pub), P.dh(ce.priv, se.pub), ce.pub, se.pub);
  const sk = P.deriveSessionKeys(P.dh(s.priv, ce.pub), P.dh(se.priv, ce.pub), ce.pub, se.pub);
  assert.deepEqual(ck.c2s, sk.c2s);
  assert.deepEqual(ck.s2c, sk.s2c);
  assert.notDeepEqual(ck.c2s, ck.s2c);

  const client = new P.SecureSession(ck.c2s, ck.s2c);
  const server = new P.SecureSession(sk.s2c, sk.c2s);
  const frame = client.seal({ t: 'loc', lat: 1.5 });
  assert.ok(!frame.includes('loc'));
  assert.deepEqual(server.open(frame), { t: 'loc', lat: 1.5 });
  assert.throws(() => server.open(frame)); // replay

  const next = JSON.parse(client.seal({ t: 'x' }));
  const body = P.unb64(next.c);
  body[0] ^= 1;
  assert.throws(() => server.open(JSON.stringify({ n: next.n, c: P.b64(body) }))); // tamper

  const th = P.transcriptHash(ce.pub, se.pub, s.pub);
  assert.ok(P.verifyProof(P.proof(P.dh(c.priv, se.pub), th), P.proof(P.dh(se.priv, c.pub), th)));
});

test('pairing URI round-trips', () => {
  const k = P.generateKeyPair();
  const token = Buffer.alloc(16, 7);
  const parsed = P.parsePairingUri(P.buildPairingUri({ host: '192.168.1.5', port: 47800, serverPub: k.pub, token }));
  assert.equal(parsed.host, '192.168.1.5');
  assert.equal(parsed.port, 47800);
  assert.deepEqual(parsed.serverPub, k.pub);
  assert.deepEqual(parsed.token, token);
  assert.throws(() => P.parsePairingUri('https://example.com'));
});
