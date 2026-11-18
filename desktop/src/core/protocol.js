'use strict';
/**
 * Meridian companion protocol v1 — cryptographic core.
 *
 * Transport: WebSocket text frames on the local network.
 * Keys:      X25519 static identity per device + fresh ephemeral per connection.
 * Session:   HKDF-SHA256( DH(cEph, sStatic) || DH(cEph, sEph), salt = cEph || sEph, info = "meridian/v1" )
 *            -> 32-byte client->server key, 32-byte server->client key.
 * Frames:    AES-256-GCM, nonce = 4 zero bytes || 64-bit big-endian counter, strictly sequential.
 *
 * The desktop is authenticated by its static key, which the companion learns
 * out of band from the pairing QR code. The companion is authenticated by an
 * HMAC over the handshake transcript keyed with DH(cStatic, sEph).
 *
 * Mirrors ios/MeridianCompanion/SecureChannel.swift — change both together.
 */
const crypto = require('crypto');

const SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');
const INFO = Buffer.from('meridian/v1');
const PROTOCOL_VERSION = 1;

const b64 = (buf) => Buffer.from(buf).toString('base64url');
const unb64 = (s) => Buffer.from(String(s), 'base64url');

function generateKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  return {
    pub: publicKey.export({ type: 'spki', format: 'der' }).subarray(SPKI_PREFIX.length),
    priv: privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(PKCS8_PREFIX.length),
  };
}

function dh(priv, pub) {
  if (priv.length !== 32 || pub.length !== 32) throw new Error('bad key length');
  return crypto.diffieHellman({
    privateKey: crypto.createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, priv]), format: 'der', type: 'pkcs8' }),
    publicKey: crypto.createPublicKey({ key: Buffer.concat([SPKI_PREFIX, pub]), format: 'der', type: 'spki' }),
  });
}

function deriveSessionKeys(dhEphStatic, dhEphEph, cEphPub, sEphPub) {
  const okm = Buffer.from(
    crypto.hkdfSync('sha256', Buffer.concat([dhEphStatic, dhEphEph]), Buffer.concat([cEphPub, sEphPub]), INFO, 64)
  );
  return { c2s: okm.subarray(0, 32), s2c: okm.subarray(32, 64) };
}

function transcriptHash(cEphPub, sEphPub, sStaticPub) {
  return crypto.createHash('sha256').update(INFO).update(cEphPub).update(sEphPub).update(sStaticPub).digest();
}

function proof(dhStaticEph, transcript) {
  return crypto.createHmac('sha256', dhStaticEph).update(transcript).digest();
}

function verifyProof(expected, actual) {
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

/** One direction-pair of AES-256-GCM keys with replay-proof counters. */
class SecureSession {
  constructor(sendKey, recvKey) {
    this.sendKey = sendKey;
    this.recvKey = recvKey;
    this.sendCounter = 0n;
    this.recvCounter = 0n;
  }

  static nonce(counter) {
    const n = Buffer.alloc(12);
    n.writeBigUInt64BE(counter, 4);
    return n;
  }

  seal(obj) {
    const counter = this.sendCounter++;
    const cipher = crypto.createCipheriv('aes-256-gcm', this.sendKey, SecureSession.nonce(counter));
    const body = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final(), cipher.getAuthTag()]);
    return JSON.stringify({ n: Number(counter), c: b64(body) });
  }

  open(text) {
    const frame = JSON.parse(text);
    if (BigInt(frame.n) !== this.recvCounter) throw new Error('out-of-order or replayed frame');
    const body = unb64(frame.c);
    if (body.length < 16) throw new Error('short frame');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.recvKey, SecureSession.nonce(this.recvCounter));
    decipher.setAuthTag(body.subarray(body.length - 16));
    const plain = Buffer.concat([decipher.update(body.subarray(0, body.length - 16)), decipher.final()]);
    this.recvCounter++;
    return JSON.parse(plain.toString('utf8'));
  }
}

function buildPairingUri({ host, port, serverPub, token }) {
  const q = new URLSearchParams({ h: host, p: String(port), k: b64(serverPub), t: b64(token) });
  return `meridian://pair?${q}`;
}

function parsePairingUri(uri) {
  const u = new URL(uri);
  if (u.protocol !== 'meridian:') throw new Error('not a Meridian pairing link');
  const host = u.searchParams.get('h');
  const port = Number(u.searchParams.get('p'));
  const serverPub = unb64(u.searchParams.get('k') || '');
  const token = unb64(u.searchParams.get('t') || '');
  if (!host || !Number.isInteger(port) || serverPub.length !== 32 || token.length < 16) {
    throw new Error('malformed pairing link');
  }
  return { host, port, serverPub, token };
}

/** Short human-checkable fingerprint of a public key. */
function fingerprint(pub) {
  const hex = crypto.createHash('sha256').update(pub).digest('hex').slice(0, 16).toUpperCase();
  return hex.match(/.{4}/g).join(' ');
}

module.exports = {
  PROTOCOL_VERSION,
  b64,
  unb64,
  generateKeyPair,
  dh,
  deriveSessionKeys,
  transcriptHash,
  proof,
  verifyProof,
  SecureSession,
  buildPairingUri,
  parsePairingUri,
  fingerprint,
};
