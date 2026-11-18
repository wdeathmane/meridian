'use strict';
/**
 * "My location" from the computer's own location service (Windows only for now).
 *
 * Opt-in, held in memory only: the position is never written to disk, never
 * logged, and never sent anywhere. It is this computer's position as Windows
 * estimates it (usually from Wi-Fi), not the phone's.
 */
const { execFile } = require('child_process');
const path = require('path');

const REFRESH_MS = 60 * 1000;
const SCRIPT = path.join(__dirname, 'locate.ps1');

class HostLocation {
  constructor({ onChange }) {
    this.onChange = onChange;
    this.timer = null;
    this.busy = false;
    this.snapshot = { enabled: false, fix: null, error: null, checkedAt: null };
  }

  setEnabled(enabled) {
    if (enabled === this.snapshot.enabled) return;
    clearInterval(this.timer);
    this.timer = null;
    this.snapshot = { enabled, fix: null, error: null, checkedAt: null };
    if (enabled) {
      this.refresh();
      this.timer = setInterval(() => this.refresh(), REFRESH_MS);
    }
    this.onChange(this.snapshot);
  }

  refresh() {
    if (this.busy || !this.snapshot.enabled) return;
    if (process.platform !== 'win32') {
      this._set(null, { code: 'unsupported', message: 'Reading this computer’s location is only implemented on Windows.' });
      return;
    }
    this.busy = true;
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT], { timeout: 30000, windowsHide: true }, (err, stdout) => {
      this.busy = false;
      if (!this.snapshot.enabled) return; // switched off while we were asking
      let result = null;
      try { result = JSON.parse(String(stdout).trim().split(/\r?\n/).pop()); } catch { /* handled below */ }
      if (!result) return this._set(null, { code: 'unavailable', message: `Could not ask Windows for a location${err ? `: ${err.message}` : '.'}` });
      if (!result.ok) {
        const disabled = /disabled|no enabled devices/i.test(result.message);
        return this._set(null, disabled
          ? { code: 'service_off', message: 'The Windows Geolocation Service is turned off on this computer. Turn on Location services in Windows Settings › Privacy & security › Location (the service must not be disabled), then try again.' }
          : { code: result.code, message: result.message.split(/\r?\n/)[0] });
      }
      this._set({ lat: result.lat, lon: result.lon, acc: Number.isFinite(result.acc) ? result.acc : null, ts: Date.now(), source: result.source }, null);
    });
  }

  _set(fix, error) {
    this.snapshot = { enabled: this.snapshot.enabled, fix, error, checkedAt: Date.now() };
    this.onChange(this.snapshot);
  }
}

module.exports = { HostLocation };
