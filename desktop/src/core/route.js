'use strict';
const { pathLength, pointAlong, isValidCoord } = require('./geo');

const MIN_SPEED_KMH = 0.5;
const MAX_SPEED_KMH = 1000;

function clampSpeed(kmh) {
  const n = Number(kmh);
  return Math.min(MAX_SPEED_KMH, Math.max(MIN_SPEED_KMH, Number.isFinite(n) ? n : 5));
}

/**
 * Where a traveller is after covering `meters` of a route.
 * route: { points: [{lat,lon}], loop: boolean }
 * Looping routes go back and forth so the position never teleports.
 */
function positionAtDistance(route, meters) {
  const points = (route.points || []).filter(isValidCoord);
  if (!points.length) return null;
  const total = pathLength(points);
  const travelled = Math.max(0, meters);

  if (total === 0) return { ...points[0], progress: 1, done: !route.loop };

  if (!route.loop) {
    const d = Math.min(travelled, total);
    return { ...pointAlong(points, d), progress: d / total, done: travelled >= total };
  }
  const cycle = travelled % (2 * total);
  const d = cycle <= total ? cycle : 2 * total - cycle;
  return { ...pointAlong(points, d), progress: d / total, done: false };
}

/** Position after `elapsedSec` at the route's own constant speed. */
function positionAt(route, elapsedSec) {
  return positionAtDistance(route, (Math.max(0, elapsedSec) * clampSpeed(route.speedKmh)) / 3.6);
}

/** Seconds a one-way traversal takes. */
function durationSec(route) {
  return pathLength((route.points || []).filter(isValidCoord)) / (clampSpeed(route.speedKmh) / 3.6);
}

module.exports = { positionAt, positionAtDistance, durationSec, clampSpeed, MIN_SPEED_KMH, MAX_SPEED_KMH };
