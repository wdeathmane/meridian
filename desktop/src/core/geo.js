'use strict';
// Pure geodesy helpers. No I/O; shared by the simulation engine, rule engine and tests.

const EARTH_RADIUS_M = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

function isValidCoord(p) {
  return (
    !!p &&
    Number.isFinite(p.lat) &&
    Number.isFinite(p.lon) &&
    p.lat >= -90 &&
    p.lat <= 90 &&
    p.lon >= -180 &&
    p.lon <= 180
  );
}

/** Great-circle distance in metres. */
function distance(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Initial bearing from a to b, degrees clockwise from north (0..360). */
function bearing(a, b) {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x =
    Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) -
    Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** Point reached by travelling `meters` from `a` on `bearingDeg`. */
function destination(a, bearingDeg, meters) {
  const d = meters / EARTH_RADIUS_M;
  const br = rad(bearingDeg);
  const lat1 = rad(a.lat);
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(br));
  const lon2 =
    rad(a.lon) +
    Math.atan2(Math.sin(br) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return { lat: deg(lat2), lon: ((deg(lon2) + 540) % 360) - 180 };
}

/** Total length of a polyline in metres. */
function pathLength(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += distance(points[i - 1], points[i]);
  return total;
}

/** Point `meters` along a polyline (clamped to its ends). */
function pointAlong(points, meters) {
  if (!points.length) return null;
  if (meters <= 0 || points.length === 1) return { ...points[0] };
  let remaining = meters;
  for (let i = 1; i < points.length; i++) {
    const seg = distance(points[i - 1], points[i]);
    if (remaining <= seg) {
      if (seg === 0) return { ...points[i] };
      return destination(points[i - 1], bearing(points[i - 1], points[i]), remaining);
    }
    remaining -= seg;
  }
  return { ...points[points.length - 1] };
}

module.exports = { EARTH_RADIUS_M, isValidCoord, distance, bearing, destination, pathLength, pointAlong };
