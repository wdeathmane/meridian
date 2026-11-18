'use strict';
/** Supervises the Python device bridge and exposes request/response over its stdio. */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const REQUEST_TIMEOUT_MS = 120 * 1000; // first use can download a developer disk image

class DeviceBridge {
  constructor(bridgeDir) {
    this.bridgeDir = bridgeDir;
    this.python =
      process.platform === 'win32'
        ? path.join(bridgeDir, '.venv', 'Scripts', 'python.exe')
        : path.join(bridgeDir, '.venv', 'bin', 'python');
    this.script = path.join(bridgeDir, 'meridian_bridge.py');
    this.child = null;
    this.pending = new Map();
    this.nextId = 1;
  }

  get installed() {
    return fs.existsSync(this.python) && fs.existsSync(this.script);
  }

  _ensure() {
    if (this.child) return;
    if (!this.installed) {
      const err = new Error('Device bridge is not installed. See README: "Device bridge setup".');
      err.code = 'bridge_missing';
      throw err;
    }
    const child = spawn(this.python, [this.script], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.child = child;
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      const waiter = this.pending.get(msg.id);
      if (!waiter) return;
      this.pending.delete(msg.id);
      clearTimeout(waiter.timer);
      if (msg.ok) waiter.resolve(msg.result);
      else waiter.reject(Object.assign(new Error(msg.error.message), { code: msg.error.code }));
    });
    child.stderr.on('data', () => {}); // library logging; drained so the pipe never blocks
    const dead = (why) => {
      if (this.child === child) this.child = null;
      for (const [id, waiter] of this.pending) {
        clearTimeout(waiter.timer);
        waiter.reject(Object.assign(new Error(`Device bridge stopped (${why})`), { code: 'bridge_exited' }));
        this.pending.delete(id);
      }
    };
    child.on('exit', (code) => dead(`exit ${code}`));
    child.on('error', (e) => dead(e.message));
  }

  request(cmd, args = {}) {
    return new Promise((resolve, reject) => {
      try { this._ensure(); } catch (e) { return reject(e); }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Object.assign(new Error(`Device bridge timed out on "${cmd}"`), { code: 'timeout' }));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ id, cmd, ...args }) + '\n');
    });
  }

  /** Closing stdin makes the bridge clear every simulated location and exit. */
  shutdown() {
    return new Promise((resolve) => {
      const child = this.child;
      if (!child) return resolve();
      const kill = setTimeout(() => { child.kill(); resolve(); }, 5000);
      child.once('exit', () => { clearTimeout(kill); resolve(); });
      child.stdin.end();
    });
  }

  /**
   * iOS 17+ exposes developer services only through a tunnel that needs
   * administrator rights to create. This asks Windows to start it elevated
   * (the user sees a UAC prompt); elsewhere the user runs it with sudo.
   */
  startTunnelService() {
    const args = ['-m', 'pymobiledevice3', 'remote', 'tunneld'];
    if (process.platform !== 'win32') {
      return { started: false, command: `sudo "${this.python}" ${args.join(' ')}` };
    }
    const ps = `Start-Process -FilePath '${this.python.replace(/'/g, "''")}' -ArgumentList '${args.join(' ')}' -Verb RunAs -WindowStyle Minimized`;
    spawn('powershell.exe', ['-NoProfile', '-Command', ps], { windowsHide: true, stdio: 'ignore' });
    return { started: true };
  }
}

module.exports = { DeviceBridge };
