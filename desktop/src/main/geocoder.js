'use strict';
/**
 * Place search through OpenStreetMap Nominatim.
 *
 * This is the only feature that sends anything the user typed off the machine,
 * so it is opt-out in Settings and runs only on an explicit search (never while
 * typing). Usage policy: identify the app, at most one request per second.
 */
const ENDPOINT = 'https://nominatim.openstreetmap.org/search';
const MIN_INTERVAL_MS = 1100;
const TIMEOUT_MS = 8000;

class Geocoder {
  constructor({ fetch, userAgent }) {
    this.fetch = fetch;
    this.userAgent = userAgent;
    this.lastAt = 0;
    this.cache = new Map();
  }

  async search(query) {
    const q = String(query || '').trim().slice(0, 200);
    if (q.length < 2) return [];
    const key = q.toLowerCase();
    if (this.cache.has(key)) return this.cache.get(key);

    const wait = this.lastAt + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastAt = Date.now();

    const url = `${ENDPOINT}?${new URLSearchParams({ format: 'jsonv2', q, limit: '6', addressdetails: '0' })}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let res;
    try {
      res = await this.fetch(url, { headers: { 'User-Agent': this.userAgent, Accept: 'application/json' }, signal: controller.signal });
    } catch (e) {
      throw new Error(controller.signal.aborted ? 'Place search timed out. Check your internet connection.' : `Place search failed: ${e.message}`);
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) throw new Error(`Place search failed (HTTP ${res.status}).`);

    const results = (await res.json())
      .map((r) => ({ name: String(r.display_name || '').slice(0, 160), lat: Number(r.lat), lon: Number(r.lon) }))
      .filter((r) => r.name && Number.isFinite(r.lat) && Number.isFinite(r.lon));
    if (this.cache.size > 50) this.cache.clear();
    this.cache.set(key, results);
    return results;
  }
}

module.exports = { Geocoder };
