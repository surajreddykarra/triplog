// Camera shot planner (hook for layer 2 animation / layer 3 video).
// Same idea as the Kia November video: one shot per leg framed on the leg's bounding box,
// long legs pull the camera out, short legs push back in, ending with a slow pull-out over the whole trip.
// Pure: planShots(legs) -> [{ kind, legIndex?, bounds: [[south,west],[north,east]], hold_ms, move_ms }]
export function planShots(legs, { padFrac = 0.15, msPerKm = 6, minMs = 1500, maxMs = 6000 } = {}) {
  const shots = []; let all = null;
  legs.forEach((leg, i) => {
    if (!leg || !leg.coords || !leg.coords.length) return;
    const b = bbox(leg.coords, padFrac); all = all ? union(all, b) : b;
    const km = (leg.distance_m || 0) / 1000;
    shots.push({ kind: "leg", legIndex: i, bounds: b, move_ms: 1200, hold_ms: clamp(km * msPerKm, minMs, maxMs) });
  });
  if (all) shots.push({ kind: "outro", bounds: all, move_ms: 4000, hold_ms: 2000 });
  return shots;
}
function bbox(coords, pad) {
  let s = 90, w = 180, n = -90, e = -180;
  for (const [lon, lat] of coords) { s = Math.min(s, lat); n = Math.max(n, lat); w = Math.min(w, lon); e = Math.max(e, lon); }
  const dy = (n - s) * pad + 0.01, dx = (e - w) * pad + 0.01;
  return [[s - dy, w - dx], [n + dy, e + dx]];
}
const union = (a, b) => [[Math.min(a[0][0], b[0][0]), Math.min(a[0][1], b[0][1])], [Math.max(a[1][0], b[1][0]), Math.max(a[1][1], b[1][1])]];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
