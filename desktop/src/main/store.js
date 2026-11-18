'use strict';
/**
 * Local-first encrypted store.
 *
 * The whole state is one JSON document, encrypted at rest with Electron's
 * safeStorage (DPAPI on Windows, Keychain on macOS) so that only the signed-in
 * OS user can read saved places, contact locations and keys.
 */
const fs = require('fs');
const path = require('path');

const MAX_LOG = 500;

function defaults() {
  return {
    version: 1,
    identity: null, // { pub, priv } base64url — desktop X25519 key pair
    profiles: [],   // { id, name, lat, lon }
    routes: [],     // { id, name, points:[{lat,lon}], speedKmh, loop }
    zones: [],      // { id, name, kind, lat, lon, radiusM }
    contacts: [],   // { id, name, pub, pairedAt, notify, sharing, last:{lat,lon,acc,ts}|null }
    rules: [],      // { id, name, type, contactId|'*', zoneId, radiusM, enabled }
    settings: {
      syncEnabled: false,
      syncPort: 47800,
      quietHours: { enabled: false, start: '22:00', end: '07:00' },
      appearance: { starfield: 'animated', parallax: true, reduceMotion: false },
      devices: { autoDetect: true, allowNetwork: false },
      privacy: { placeSearch: true, myLocation: false },
      diagnostics: { fileLog: false },
    },
    // UDID of a device we changed the location of and have not yet confirmed cleared.
    pendingClear: null,
    log: [],        // { ts, kind, message }
  };
}

class Store {
  constructor(filePath, safeStorage) {
    this.filePath = filePath;
    this.safeStorage = safeStorage;
    this.encrypted = !!safeStorage && safeStorage.isEncryptionAvailable();
    this.data = defaults();
    this._timer = null;
  }

  load() {
    try {
      const raw = fs.readFileSync(this.filePath);
      const text = raw.subarray(0, 4).toString() === 'MRD1'
        ? this.safeStorage.decryptString(raw.subarray(4))
        : raw.toString('utf8');
      const parsed = JSON.parse(text);
      const base = defaults();
      const settings = { ...base.settings, ...(parsed.settings || {}) };
      // Settings groups added in later versions must exist even in older files.
      for (const [key, value] of Object.entries(base.settings)) {
        if (value && typeof value === 'object') settings[key] = { ...value, ...((parsed.settings || {})[key] || {}) };
      }
      this.data = { ...base, ...parsed, settings };
    } catch (e) {
      if (e.code !== 'ENOENT') {
        // Keep the unreadable file for recovery instead of overwriting it.
        try { fs.renameSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}`); } catch { /* ignore */ }
      }
      this.data = defaults();
    }
    return this.data;
  }

  /** Debounced save. */
  save() {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.flush(), 250);
  }

  flush() {
    clearTimeout(this._timer);
    this._timer = null;
    const text = JSON.stringify(this.data);
    const body = this.encrypted
      ? Buffer.concat([Buffer.from('MRD1'), this.safeStorage.encryptString(text)])
      : Buffer.from(text, 'utf8');
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, this.filePath);
  }

  reset() {
    this.data = defaults();
    this.flush();
  }

  log(kind, message) {
    this.data.log.unshift({ ts: Date.now(), kind, message });
    if (this.data.log.length > MAX_LOG) this.data.log.length = MAX_LOG;
    this.save();
  }
}

module.exports = { Store, defaults };
