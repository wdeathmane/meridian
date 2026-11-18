'use strict';
const { distance, isValidCoord } = require('./geo');

const RULE_TYPES = ['enter', 'leave', 'beyond', 'near'];
const STALE_FIX_MS = 10 * 60 * 1000;

/**
 * Is `date` inside the quiet-hours window? Handles windows that wrap midnight.
 * quiet: { enabled, start: 'HH:MM', end: 'HH:MM' }
 */
function inQuietHours(quiet, date = new Date()) {
  if (!quiet || !quiet.enabled) return false;
  const toMin = (s) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(s || '');
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  };
  const start = toMin(quiet.start);
  const end = toMin(quiet.end);
  if (start === null || end === null || start === end) return false;
  const now = date.getHours() * 60 + date.getMinutes();
  return start < end ? now >= start && now < end : now >= start || now < end;
}

/** Radius a rule tests against: zone radius for enter/leave, the rule's own for beyond/near. */
function ruleRadius(rule, zone) {
  if (rule.type === 'beyond' || rule.type === 'near') return Math.max(10, Number(rule.radiusM) || zone.radiusM);
  return zone.radiusM;
}

function describe(rule, zone, contactName) {
  const r = Math.round(ruleRadius(rule, zone));
  const dist = r >= 1000 ? `${(r / 1000).toFixed(1)} km` : `${r} m`;
  switch (rule.type) {
    case 'enter': return `${contactName} arrived at ${zone.name}`;
    case 'leave': return `${contactName} left ${zone.name}`;
    case 'beyond': return `${contactName} is more than ${dist} from ${zone.name}`;
    case 'near': return `${contactName} is within ${dist} of ${zone.name}`;
    default: return `${contactName}: ${rule.type} ${zone.name}`;
  }
}

/**
 * Edge-triggered rule evaluation with hysteresis.
 * State is kept per (rule, contact); the first fix only seeds state so that
 * starting the app never fires a burst of "arrived" alerts.
 */
class RuleEngine {
  constructor() {
    this.inside = new Map(); // `${ruleId}:${contactId}` -> boolean
  }

  forgetContact(contactId) {
    for (const key of this.inside.keys()) if (key.endsWith(`:${contactId}`)) this.inside.delete(key);
  }

  forgetRule(ruleId) {
    for (const key of this.inside.keys()) if (key.startsWith(`${ruleId}:`)) this.inside.delete(key);
  }

  /**
   * @returns {Array<{ruleId, contactId, type, zoneId, message, distanceM}>}
   */
  evaluate({ rules, zones, contact, fix, now = Date.now() }) {
    if (!isValidCoord(fix)) return [];
    if (fix.ts && now - fix.ts > STALE_FIX_MS) return [];
    const events = [];
    for (const rule of rules) {
      if (!rule.enabled || !RULE_TYPES.includes(rule.type)) continue;
      if (rule.contactId !== '*' && rule.contactId !== contact.id) continue;
      const zone = zones.find((z) => z.id === rule.zoneId);
      if (!zone || !isValidCoord(zone)) continue;

      const radius = ruleRadius(rule, zone);
      const margin = Math.max(15, radius * 0.1);
      const d = distance(fix, zone);
      const key = `${rule.id}:${contact.id}`;
      const was = this.inside.get(key);
      // Enter at the boundary, leave only once clearly outside it.
      const is = was === true ? d <= radius + margin : d <= radius;
      this.inside.set(key, is);
      if (was === undefined || was === is) continue;

      const fires =
        (is && (rule.type === 'enter' || rule.type === 'near')) ||
        (!is && (rule.type === 'leave' || rule.type === 'beyond'));
      if (fires) {
        events.push({
          ruleId: rule.id,
          contactId: contact.id,
          type: rule.type,
          zoneId: zone.id,
          distanceM: Math.round(d),
          message: describe(rule, zone, contact.name),
        });
      }
    }
    return events;
  }
}

module.exports = { RuleEngine, inQuietHours, ruleRadius, describe, RULE_TYPES, STALE_FIX_MS };
