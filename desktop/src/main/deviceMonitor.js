'use strict';
/**
 * Keeps an up-to-date picture of attached Apple devices by polling the bridge.
 * Emits 'change' only when something actually changed, so the UI never churns.
 *
 * A device here is merely *connected*. Whether a developer session is open
 * (`session`) and whether a location is being simulated are separate facts.
 */
const { EventEmitter } = require('events');

const POLL_MS = 4000;

class DeviceMonitor extends EventEmitter {
  constructor({ bridge }) {
    super();
    this.bridge = bridge;
    this.timer = null;
    this.inFlight = null;
    this.snapshot = { devices: [], tunneldRunning: false, error: null, checkedAt: null };
    this._signature = '';
  }

  start() {
    if (this.timer || !this.bridge.installed) return;
    this.refresh();
    this.timer = setInterval(() => this.refresh(), POLL_MS);
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  /** Poll now. Concurrent callers share one request. */
  refresh() {
    if (this.inFlight) return this.inFlight;
    this.inFlight = (async () => {
      let next;
      try {
        const r = await this.bridge.request('devices');
        next = { devices: r.devices, tunneldRunning: r.tunneldRunning, error: null };
      } catch (e) {
        next = { devices: [], tunneldRunning: false, error: { code: e.code || 'error', message: e.message } };
      }
      const signature = JSON.stringify(next);
      const previous = this.snapshot;
      this.snapshot = { ...next, checkedAt: Date.now() };
      if (signature !== this._signature) {
        this._signature = signature;
        this.emit('change', this.snapshot, previous);
      }
      return this.snapshot;
    })().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }
}

module.exports = { DeviceMonitor, POLL_MS };
