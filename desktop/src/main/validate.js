'use strict';
/** Validation for everything the UI is allowed to save. The renderer is never trusted with raw writes. */
const { isValidCoord } = require('../core/geo');
const { RULE_TYPES } = require('../core/rules');
const { clampSpeed } = require('../core/route');

const text = (v, max = 60) => String(v ?? '').trim().slice(0, max);
const num = (v, lo, hi, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};
const coord = (x) => {
  const p = { lat: Number(x.lat), lon: Number(x.lon) };
  if (!isValidCoord(p)) throw new Error('Invalid coordinates');
  return p;
};

/** @param {object} data  current store data, for cross-references */
function sanitizers(data) {
  return {
    profiles: (x) => ({ name: text(x.name) || 'Untitled place', ...coord(x) }),
    routes(x) {
      const points = (Array.isArray(x.points) ? x.points : [])
        .map((p) => ({ lat: Number(p.lat), lon: Number(p.lon) }))
        .filter(isValidCoord)
        .slice(0, 2000);
      if (points.length < 2) throw new Error('A route needs at least two points');
      return { name: text(x.name) || 'Untitled route', points, speedKmh: clampSpeed(x.speedKmh), loop: !!x.loop };
    },
    zones(x) {
      const kind = ['home', 'school', 'work', 'custom'].includes(x.kind) ? x.kind : 'custom';
      return { name: text(x.name) || 'Untitled zone', kind, ...coord(x), radiusM: num(x.radiusM, 25, 100000, 150) };
    },
    rules(x) {
      if (!RULE_TYPES.includes(x.type)) throw new Error('Unknown alert type');
      if (!data.zones.some((z) => z.id === x.zoneId)) throw new Error('Pick a zone');
      const contactId = x.contactId === '*' || data.contacts.some((c) => c.id === x.contactId) ? x.contactId : '*';
      return { type: x.type, zoneId: x.zoneId, contactId, radiusM: num(x.radiusM, 10, 500000, 1000), enabled: x.enabled !== false };
    },
  };
}

/** Merge a settings patch from the UI into `settings`, accepting only known keys and values. */
function applySettingsPatch(settings, patch) {
  const hhmm = (v, d) => (/^\d{1,2}:\d{2}$/.test(v || '') ? v : d);
  if (patch.quietHours) {
    settings.quietHours = {
      enabled: !!patch.quietHours.enabled,
      start: hhmm(patch.quietHours.start, settings.quietHours.start),
      end: hhmm(patch.quietHours.end, settings.quietHours.end),
    };
  }
  if (patch.appearance) {
    const a = patch.appearance;
    if (['animated', 'still', 'off'].includes(a.starfield)) settings.appearance.starfield = a.starfield;
    if (typeof a.parallax === 'boolean') settings.appearance.parallax = a.parallax;
    if (typeof a.reduceMotion === 'boolean') settings.appearance.reduceMotion = a.reduceMotion;
  }
  if (patch.devices) {
    if (typeof patch.devices.autoDetect === 'boolean') settings.devices.autoDetect = patch.devices.autoDetect;
    if (typeof patch.devices.allowNetwork === 'boolean') settings.devices.allowNetwork = patch.devices.allowNetwork;
  }
  if (patch.privacy && typeof patch.privacy.placeSearch === 'boolean') settings.privacy.placeSearch = patch.privacy.placeSearch;
  if (patch.privacy && typeof patch.privacy.myLocation === 'boolean') settings.privacy.myLocation = patch.privacy.myLocation;
  if (patch.diagnostics && typeof patch.diagnostics.fileLog === 'boolean') settings.diagnostics.fileLog = patch.diagnostics.fileLog;
  return settings;
}

module.exports = { sanitizers, applySettingsPatch, text };
