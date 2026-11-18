'use strict';
/**
 * LAN sync server for consent-based companion devices.
 *
 * A companion can only ever connect if its owner scanned a one-time pairing
 * code (or was paired before and has not revoked). The companion decides when
 * to share; this server only receives what it is sent.
 */
const { EventEmitter } = require('events');
const crypto = require('crypto');
const os = require('os');
const { WebSocketServer } = require('ws');
const P = require('../core/protocol');
const { isValidCoord } = require('../core/geo');

const PAIRING_TTL_MS = 5 * 60 * 1000;
const HANDSHAKE_TIMEOUT_MS = 10 * 1000;
const MAX_PAYLOAD = 8 * 1024;
const MIN_FIX_INTERVAL_MS = 900;

function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) return a.address;
    }
  }
  return '127.0.0.1';
}

class SyncServer extends EventEmitter {
  /**
   * @param {object} opts
   * @param {{pub:Buffer, priv:Buffer}} opts.identity  desktop static key pair
   * @param {() => Array} opts.getContacts             current paired contacts ({id, pub(base64url), ...})
   * @param {(contactId:string) => Array} opts.getTransparency  rules that concern a contact, shown to them
   */
  constructor({ identity, getContacts, getTransparency }) {
    super();
    this.identity = identity;
    this.getContacts = getContacts;
    this.getTransparency = getTransparency || (() => []);
    this.wss = null;
    this.port = null;
    this.pairing = null; // { token:Buffer, expiresAt:number }
    this.online = new Map(); // contactId -> { ws, session }
  }

  get running() {
    return !!this.wss;
  }

  start(port, host = '0.0.0.0') {
    if (this.wss) return Promise.resolve(this.port);
    return new Promise((resolve, reject) => {
      const wss = new WebSocketServer({ port, host, maxPayload: MAX_PAYLOAD });
      wss.once('error', reject);
      wss.once('listening', () => {
        wss.off('error', reject);
        wss.on('error', (e) => this.emit('error', e));
        this.wss = wss;
        this.port = wss.address().port;
        wss.on('connection', (ws) => this._onConnection(ws));
        resolve(this.port);
      });
    });
  }

  stop() {
    if (!this.wss) return Promise.resolve();
    const wss = this.wss;
    this.wss = null;
    this.pairing = null;
    for (const { ws } of this.online.values()) ws.terminate();
    this.online.clear();
    return new Promise((resolve) => wss.close(() => resolve()));
  }

  /** Create a single-use pairing code. Replaces any previous unused one. */
  createPairing(host = lanAddress()) {
    if (!this.wss) throw new Error('Sync is not running');
    const token = crypto.randomBytes(16);
    this.pairing = { token, expiresAt: Date.now() + PAIRING_TTL_MS };
    return {
      uri: P.buildPairingUri({ host, port: this.port, serverPub: this.identity.pub, token }),
      expiresAt: this.pairing.expiresAt,
      host,
      port: this.port,
    };
  }

  isOnline(contactId) {
    return this.online.has(contactId);
  }

  /** Tell a contact their access was removed on the desktop, then drop them. */
  revoke(contactId) {
    const peer = this.online.get(contactId);
    if (!peer) return;
    try {
      peer.ws.send(peer.session.seal({ t: 'revoked' }));
    } catch { /* socket already gone */ }
    peer.ws.close(4401, 'revoked');
    this.online.delete(contactId);
  }

  /** Re-send the list of alert rules that concern each connected contact. */
  pushTransparency() {
    for (const [contactId, peer] of this.online) {
      try {
        peer.ws.send(peer.session.seal({ t: 'rules', items: this.getTransparency(contactId) }));
      } catch { /* ignore */ }
    }
  }

  _onConnection(ws) {
    let stage = 'hello';
    let session = null;
    let sEph = null;
    let cEphPub = null;
    let contactId = null;
    let lastFixAt = 0;

    const fail = (code, reason) => {
      try { ws.close(code, reason); } catch { /* ignore */ }
    };
    const timer = setTimeout(() => stage !== 'ready' && fail(4408, 'handshake timeout'), HANDSHAKE_TIMEOUT_MS);

    ws.on('close', () => {
      clearTimeout(timer);
      if (contactId && this.online.get(contactId)?.ws === ws) {
        this.online.delete(contactId);
        this.emit('presence', contactId, false);
      }
    });
    ws.on('error', () => {});

    ws.on('message', (data, isBinary) => {
      if (isBinary) return fail(4400, 'text frames only');
      try {
        const text = data.toString('utf8');
        if (stage === 'hello') {
          const msg = JSON.parse(text);
          if (msg.t !== 'hello' || msg.v !== P.PROTOCOL_VERSION) return fail(4400, 'bad hello');
          cEphPub = P.unb64(msg.eph);
          if (cEphPub.length !== 32) return fail(4400, 'bad key');
          sEph = P.generateKeyPair();
          const keys = P.deriveSessionKeys(
            P.dh(this.identity.priv, cEphPub),
            P.dh(sEph.priv, cEphPub),
            cEphPub,
            sEph.pub
          );
          session = new P.SecureSession(keys.s2c, keys.c2s);
          ws.send(JSON.stringify({ t: 'hello', v: P.PROTOCOL_VERSION, eph: P.b64(sEph.pub) }));
          stage = 'auth';
          return;
        }

        const msg = session.open(text);

        if (stage === 'auth') {
          if (msg.t !== 'auth') return fail(4400, 'expected auth');
          const cStaticPub = P.unb64(msg.pub);
          if (cStaticPub.length !== 32) return fail(4400, 'bad key');
          const expected = P.proof(
            P.dh(sEph.priv, cStaticPub),
            P.transcriptHash(cEphPub, sEph.pub, this.identity.pub)
          );
          if (!P.verifyProof(expected, P.unb64(msg.proof))) return fail(4403, 'bad proof');

          const pubText = P.b64(cStaticPub);
          const name = String(msg.name || 'Companion').slice(0, 40);
          let contact = this.getContacts().find((c) => c.pub === pubText);

          if (!contact) {
            const pairing = this.pairing;
            const token = msg.pairToken ? P.unb64(msg.pairToken) : null;
            const ok =
              pairing &&
              token &&
              Date.now() < pairing.expiresAt &&
              token.length === pairing.token.length &&
              crypto.timingSafeEqual(token, pairing.token);
            if (!ok) return fail(4403, 'not paired');
            this.pairing = null; // single use
            contact = { id: crypto.randomUUID(), pub: pubText, name };
            this.emit('paired', contact);
          }

          contactId = contact.id;
          const previous = this.online.get(contactId);
          if (previous) previous.ws.terminate();
          this.online.set(contactId, { ws, session });
          stage = 'ready';
          clearTimeout(timer);
          ws.send(session.seal({ t: 'welcome', desktop: os.hostname(), contactId }));
          ws.send(session.seal({ t: 'rules', items: this.getTransparency(contactId) }));
          this.emit('presence', contactId, true);
          return;
        }

        // stage === 'ready'
        switch (msg.t) {
          case 'loc': {
            const now = Date.now();
            if (now - lastFixAt < MIN_FIX_INTERVAL_MS) return;
            const fix = {
              lat: Number(msg.lat),
              lon: Number(msg.lon),
              acc: Number.isFinite(Number(msg.acc)) ? Math.max(0, Number(msg.acc)) : null,
              // Never trust a timestamp from the future.
              ts: Math.min(now, Number.isFinite(Number(msg.ts)) ? Number(msg.ts) : now),
            };
            if (!isValidCoord(fix)) return;
            lastFixAt = now;
            this.emit('fix', contactId, fix);
            return;
          }
          case 'sharing':
            this.emit('sharing', contactId, !!msg.enabled);
            return;
          case 'revoke':
            this.emit('revoked', contactId);
            this.online.delete(contactId);
            ws.close(1000, 'revoked by companion');
            return;
          case 'ping':
            ws.send(session.seal({ t: 'pong' }));
            return;
          default:
            return;
        }
      } catch {
        fail(4400, 'protocol error');
      }
    });
  }
}

module.exports = { SyncServer, lanAddress, PAIRING_TTL_MS };
