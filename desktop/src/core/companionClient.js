'use strict';
/**
 * Reference companion client (Node). Used by the integration tests and by
 * tools/companion-sim.js; the iOS app implements the same protocol in Swift.
 */
const { EventEmitter } = require('events');
const WebSocket = require('ws');
const P = require('./protocol');

class CompanionClient extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.host
   * @param {number} o.port
   * @param {Buffer} o.serverPub   desktop static public key (from the pairing code)
   * @param {{pub:Buffer, priv:Buffer}} o.identity  this companion's static key pair
   * @param {string} o.name
   * @param {Buffer} [o.pairToken] one-time token, first connection only
   */
  constructor(o) {
    super();
    Object.assign(this, o);
    this.ws = null;
    this.session = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const eph = P.generateKeyPair();
      const ws = new WebSocket(`ws://${this.host}:${this.port}`);
      this.ws = ws;
      let stage = 'hello';
      let settled = false;
      const done = (err, value) => {
        if (settled) return;
        settled = true;
        err ? reject(err) : resolve(value);
      };

      ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', v: P.PROTOCOL_VERSION, eph: P.b64(eph.pub) })));
      ws.on('error', (e) => done(e));
      ws.on('close', (code, reason) => {
        done(new Error(`closed during handshake: ${code} ${reason}`));
        this.emit('close', code, String(reason));
      });
      ws.on('message', (data) => {
        try {
          const text = data.toString('utf8');
          if (stage === 'hello') {
            const msg = JSON.parse(text);
            const sEphPub = P.unb64(msg.eph);
            const keys = P.deriveSessionKeys(
              P.dh(eph.priv, this.serverPub),
              P.dh(eph.priv, sEphPub),
              eph.pub,
              sEphPub
            );
            this.session = new P.SecureSession(keys.c2s, keys.s2c);
            const proof = P.proof(
              P.dh(this.identity.priv, sEphPub),
              P.transcriptHash(eph.pub, sEphPub, this.serverPub)
            );
            const auth = { t: 'auth', pub: P.b64(this.identity.pub), proof: P.b64(proof), name: this.name };
            if (this.pairToken) auth.pairToken = P.b64(this.pairToken);
            ws.send(this.session.seal(auth));
            stage = 'auth';
            return;
          }
          const msg = this.session.open(text);
          if (stage === 'auth' && msg.t === 'welcome') {
            stage = 'ready';
            done(null, msg);
            return;
          }
          this.emit('message', msg);
        } catch (e) {
          done(e);
          ws.close();
        }
      });
    });
  }

  send(obj) {
    this.ws.send(this.session.seal(obj));
  }

  sendLocation(lat, lon, acc = 10) {
    this.send({ t: 'loc', lat, lon, acc, ts: Date.now() });
  }

  close() {
    if (this.ws) this.ws.close();
  }
}

module.exports = { CompanionClient };
