'use strict';
/**
 * Optional diagnostic log: JSON lines, one event per line, for troubleshooting
 * device and network problems.
 *
 * It is plain text on disk, so by contract it carries technical events only —
 * never coordinates, place names or contact names. Those live in the encrypted
 * activity log instead.
 */
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 1024 * 1024;

class DiagnosticLog {
  constructor({ dir, isEnabled }) {
    this.dir = dir;
    this.file = path.join(dir, 'diagnostics.jsonl');
    this.isEnabled = isEnabled;
  }

  /**
   * @param {'info'|'warn'|'error'} level
   * @param {string} component  e.g. 'bridge', 'devices', 'sync', 'simulation'
   * @param {string} event      short machine-friendly name
   * @param {object} [data]     technical detail only
   */
  write(level, component, event, data) {
    if (!this.isEnabled()) return;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      try {
        if (fs.statSync(this.file).size > MAX_BYTES) fs.renameSync(this.file, `${this.file}.1`);
      } catch { /* no file yet */ }
      fs.appendFileSync(this.file, JSON.stringify({ ts: new Date().toISOString(), level, component, event, ...(data ? { data } : {}) }) + '\n');
    } catch { /* diagnostics must never break the app */ }
  }

  clear() {
    for (const f of [this.file, `${this.file}.1`]) {
      try { fs.unlinkSync(f); } catch { /* ignore */ }
    }
  }
}

module.exports = { DiagnosticLog };
