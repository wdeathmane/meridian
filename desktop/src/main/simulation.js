'use strict';
/**
 * Location simulation engine.
 *
 * Target 'virtual'  -> preview only: the position moves on the map inside this app.
 * Target <udid>     -> device-level: the position is pushed to that iPhone/iPad
 *                      through the developer bridge, and every app on the device
 *                      (including ones that share location onward) sees it.
 *
 * One loop drives everything. Each second it either advances a running route,
 * or — for a held position on a device — re-sends it periodically so a dropped
 * developer session is noticed and rebuilt instead of silently going stale.
 *
 * phase: idle | running | paused | recovering
 *   `applied` is true only after the device acknowledged the current position.
 */
const { isValidCoord } = require('../core/geo');
const { positionAtDistance, clampSpeed } = require('../core/route');

const TICK_MS = 1000;
const KEEPALIVE_MS = 15 * 1000;
const RETRY_MS = 3 * 1000;
const GIVE_UP_MS = 90 * 1000;

class Simulation {
  /**
   * @param {object} o
   * @param {{request:(cmd:string,args?:object)=>Promise<any>}} o.bridge
   * @param {(status:object)=>void} o.onUpdate
   * @param {(kind:string,message:string)=>void} o.log
   * @param {()=>number} [o.now]  injectable clock for tests
   */
  constructor({ bridge, onUpdate, log, now = Date.now }) {
    this.bridge = bridge;
    this.onUpdate = onUpdate;
    this.log = log;
    this.now = now;
    this.timer = null;
    this.busy = false;
    this.route = null;
    this.travelled = 0;
    this.lastTick = 0;
    this.lastApplied = 0;
    this.failingSince = 0;
    this.lastRetry = 0;
    this.resumePhase = 'running';
    this.status = this._idle();
  }

  _idle(error = null) {
    return {
      phase: 'idle', active: false, mode: null, target: 'virtual', targetName: null, position: null,
      routeId: null, routeName: null, progress: 0, speedKmh: null, applied: false, transport: null, error,
    };
  }

  _emit() {
    this.status.active = this.status.phase !== 'idle';
    this.onUpdate({ ...this.status });
  }

  get isDevice() {
    return this.status.target !== 'virtual';
  }

  async _push(position) {
    if (!this.isDevice) return;
    const r = await this.bridge.request('set', { udid: this.status.target, lat: position.lat, lon: position.lon });
    this.status.applied = true;
    this.status.transport = (r && r.transport) || null;
    this.lastApplied = this.now();
  }

  // ---------- commands ----------

  async setStatic({ target, targetName, lat, lon }) {
    const position = { lat: Number(lat), lon: Number(lon) };
    if (!isValidCoord(position)) throw new Error('Invalid coordinates');
    await this._begin(target);
    this.route = null;
    this.status = { ...this._idle(), phase: 'running', mode: 'static', target, targetName: targetName || null, position };
    try {
      await this._push(position);
    } catch (e) {
      this.status = this._idle(e.message);
      this._emit();
      throw e;
    }
    this.log('simulation', `Holding ${position.lat.toFixed(5)}, ${position.lon.toFixed(5)} on ${this._targetLabel()}`);
    this._startLoop();
    this._emit();
  }

  async playRoute({ target, targetName, route, speedKmh }) {
    if (!route || (route.points || []).filter(isValidCoord).length < 2) throw new Error('A route needs at least two points');
    await this._begin(target);
    this.route = route;
    this.travelled = 0;
    const first = positionAtDistance(route, 0);
    this.status = {
      ...this._idle(), phase: 'running', mode: 'route', target, targetName: targetName || null,
      routeId: route.id, routeName: route.name, speedKmh: clampSpeed(speedKmh ?? route.speedKmh),
      position: { lat: first.lat, lon: first.lon },
    };
    try {
      await this._push(first);
    } catch (e) {
      this.status = this._idle(e.message);
      this._emit();
      throw e;
    }
    this.log('simulation', `Route "${route.name}" at ${this.status.speedKmh} km/h on ${this._targetLabel()}`);
    this._startLoop();
    this._emit();
  }

  pause() {
    if (this.status.mode !== 'route' || this.status.phase !== 'running') return;
    this.status.phase = 'paused';
    this.log('simulation', `Route paused at ${Math.round(this.status.progress * 100)}%`);
    this._emit();
  }

  resume() {
    if (this.status.phase !== 'paused') return;
    this.status.phase = 'running';
    this.lastTick = this.now();
    this.log('simulation', 'Route resumed');
    this._emit();
  }

  setSpeed(speedKmh) {
    if (this.status.mode !== 'route') return;
    this.status.speedKmh = clampSpeed(speedKmh);
    this._emit();
  }

  async stop() {
    await this._haltLoop();
    const was = this.status;
    this.status = this._idle();
    this.route = null;
    if (was.phase !== 'idle' && was.target !== 'virtual') {
      try {
        await this.bridge.request('clear', { udid: was.target });
        this.log('simulation', `Simulation cleared on ${was.targetName || was.target}; the device is back on real GPS`);
      } catch (e) {
        this.status.error = `Could not confirm the device returned to real GPS: ${e.message} Restarting the device always clears a simulated location.`;
        this.log('error', this.status.error);
      }
    } else if (was.phase !== 'idle') {
      this.log('simulation', 'Preview stopped');
    }
    this._emit();
  }

  // ---------- loop ----------

  _startLoop() {
    this.lastTick = this.now();
    this.failingSince = 0;
    this.timer = setInterval(() => this._tick(), TICK_MS);
  }

  async _tick() {
    if (this.busy || this.status.phase === 'idle') return;
    this.busy = true;
    const s = this.status;
    const now = this.now();
    try {
      if (s.phase === 'recovering') {
        if (now - this.lastRetry < RETRY_MS) return;
        this.lastRetry = now;
        await this._push(s.position);
        s.phase = this.resumePhase;
        s.error = null;
        this.failingSince = 0;
        this.lastTick = now;
        this.log('device', `Developer session to ${s.targetName || s.target} re-established`);
        this._emit();
        return;
      }

      if (s.mode === 'route' && s.phase === 'running') {
        this.travelled += ((now - this.lastTick) / 1000) * (s.speedKmh / 3.6);
        this.lastTick = now;
        const p = positionAtDistance(this.route, this.travelled);
        s.position = { lat: p.lat, lon: p.lon };
        s.progress = p.progress;
        await this._push(p);
        if (p.done) {
          s.mode = 'static'; // hold the final position until stopped
          s.routeId = null;
          this.log('simulation', `Route "${s.routeName}" finished; holding the final position`);
        }
        this._emit();
        return;
      }

      // Holding a position (static, or a paused route): keep the device session honest.
      if (this.isDevice && now - this.lastApplied >= KEEPALIVE_MS) {
        await this._push(s.position);
        this._emit();
      }
    } catch (e) {
      this._onPushFailure(e, now);
    } finally {
      this.busy = false;
    }
  }

  _onPushFailure(e, now) {
    const s = this.status;
    if (s.phase !== 'recovering') {
      this.resumePhase = s.phase;
      s.phase = 'recovering';
      this.failingSince = now;
      this.lastRetry = now;
      this.log('error', `Lost the developer session to ${s.targetName || s.target}: ${e.message}`);
    }
    s.applied = false;
    s.error = e.message;
    if (now - this.failingSince >= GIVE_UP_MS) {
      clearInterval(this.timer);
      this.timer = null;
      this.route = null;
      this.status = this._idle(
        `Stopped: the device could not be reached for ${GIVE_UP_MS / 1000} seconds. It may still report the last simulated location until it is reconnected and cleared, or restarted.`
      );
      this.log('error', this.status.error);
    }
    this._emit();
  }

  /** Never leave a previous device simulating when the user picks another target. */
  async _begin(nextTarget) {
    await this._haltLoop();
    const prev = this.status;
    if (prev.phase !== 'idle' && prev.target !== 'virtual' && prev.target !== nextTarget) {
      try { await this.bridge.request('clear', { udid: prev.target }); } catch { /* best effort */ }
    }
  }

  async _haltLoop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const deadline = Date.now() + 5000;
    while (this.busy && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  }

  _targetLabel() {
    return this.isDevice ? `device ${this.status.targetName || this.status.target}` : 'in-app preview';
  }
}

module.exports = { Simulation, KEEPALIVE_MS, GIVE_UP_MS };
