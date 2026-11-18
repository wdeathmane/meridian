'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('events');
const P = require('../src/core/protocol');
const { SyncServer } = require('../src/main/syncServer');
const { CompanionClient } = require('../src/core/companionClient');

async function setup() {
  const contacts = [];
  const server = new SyncServer({
    identity: P.generateKeyPair(),
    getContacts: () => contacts,
    getTransparency: () => [{ type: 'enter', zone: 'Home' }],
  });
  server.on('paired', (c) => contacts.push(c));
  await server.start(0, '127.0.0.1');
  return { server, contacts };
}

function clientFor(server, identity, extra = {}) {
  const pairing = extra.pair ? P.parsePairingUri(server.createPairing('127.0.0.1').uri) : null;
  return new CompanionClient({
    host: '127.0.0.1',
    port: server.port,
    serverPub: extra.serverPub || server.identity.pub,
    identity,
    name: 'Test Phone',
    pairToken: extra.token || (pairing && pairing.token),
  });
}

test('pair, share a location, reconnect without a token, revoke', async (t) => {
  const { server, contacts } = await setup();
  t.after(() => server.stop());
  const identity = P.generateKeyPair();

  const client = clientFor(server, identity, { pair: true });
  const rulesMsg = once(client, 'message');
  const welcome = await client.connect();
  assert.equal(contacts.length, 1);
  assert.equal(contacts[0].name, 'Test Phone');
  assert.equal(welcome.contactId, contacts[0].id);
  assert.ok(server.isOnline(contacts[0].id));
  assert.deepEqual((await rulesMsg)[0], { t: 'rules', items: [{ type: 'enter', zone: 'Home' }] });

  const fix = once(server, 'fix');
  client.sendLocation(51.5, -0.12, 8);
  const [id, got] = await fix;
  assert.equal(id, contacts[0].id);
  assert.equal(got.lat, 51.5);
  assert.equal(got.lon, -0.12);

  const gone = once(server, 'presence');
  client.close();
  assert.equal((await gone)[1], false);

  // Known device reconnects with no token; still exactly one contact.
  const again = clientFor(server, identity);
  await again.connect();
  assert.equal(contacts.length, 1);

  const revoked = once(server, 'revoked');
  again.send({ t: 'revoke' });
  assert.equal((await revoked)[0], contacts[0].id);
});

test('unknown device without a valid token is refused', async (t) => {
  const { server, contacts } = await setup();
  t.after(() => server.stop());
  await assert.rejects(clientFor(server, P.generateKeyPair()).connect());
  await assert.rejects(clientFor(server, P.generateKeyPair(), { token: Buffer.alloc(16, 1) }).connect());
  assert.equal(contacts.length, 0);
});

test('pairing token is single use', async (t) => {
  const { server, contacts } = await setup();
  t.after(() => server.stop());
  const { token } = P.parsePairingUri(server.createPairing('127.0.0.1').uri);
  await clientFor(server, P.generateKeyPair(), { token }).connect();
  await assert.rejects(clientFor(server, P.generateKeyPair(), { token }).connect());
  assert.equal(contacts.length, 1);
});

test('a client that expects a different desktop key cannot complete the handshake', async (t) => {
  const { server } = await setup();
  t.after(() => server.stop());
  const wrong = P.generateKeyPair().pub;
  await assert.rejects(clientFor(server, P.generateKeyPair(), { pair: true, serverPub: wrong }).connect());
});

test('invalid coordinates are dropped', async (t) => {
  const { server } = await setup();
  t.after(() => server.stop());
  const client = clientFor(server, P.generateKeyPair(), { pair: true });
  await client.connect();
  let fixes = 0;
  server.on('fix', () => fixes++);
  client.send({ t: 'loc', lat: 999, lon: 0 });
  client.send({ t: 'ping' });
  await once(client, 'message'); // pong: server processed both frames
  assert.equal(fixes, 0);
  client.close();
});
