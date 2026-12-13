// Trip JSON format (see SCHEMA.md). Pure module: no DOM, works in browser and Node.
export const FORMAT = "roadtrip-map";
export const VERSION = 1;

let _n = 0;
export const newId = (p = "id") => p + "_" + Date.now().toString(36) + (_n++).toString(36);

export function emptyTrip() {
  return {
    format: FORMAT, version: VERSION, title: "Untitled road trip",
    stops: [], legs: [],
    routing: { provider: "osrm", profile: "driving", server: "https://router.project-osrm.org" },
    map: { basemap: "dark" },
    callouts: { enabled: true, items: [] },
    extensions: {}
  };
}

const num = (v, name) => { const n = Number(v); if (!Number.isFinite(n)) throw new Error(name + " must be a number"); return n; };
function latlon(o, where) {
  const lat = num(o.lat, where + ".lat"), lon = num(o.lon ?? o.lng, where + ".lon");
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) throw new Error(where + ": lat/lon out of range");
  return { lat: +lat.toFixed(6), lon: +lon.toFixed(6) };
}

// Accepts a loose object (from a file or an agent) and returns a clean, complete trip.
// Throws Error with a readable message when the input can't be used.
export function normalizeTrip(input) {
  if (typeof input === "string") input = JSON.parse(input);
  if (!input || typeof input !== "object") throw new Error("trip must be a JSON object");
  if (input.format && input.format !== FORMAT) throw new Error("format must be '" + FORMAT + "'");
  if (input.version && input.version > VERSION) throw new Error("trip version " + input.version + " is newer than this app (" + VERSION + ")");
  const t = emptyTrip();
  t.title = String(input.title || t.title);
  if (!Array.isArray(input.stops)) throw new Error("stops must be an array");
  const ids = new Set();
  t.stops = input.stops.map((s, i) => {
    const id = String(s.id || ("s" + (i + 1)));
    if (ids.has(id)) throw new Error("duplicate stop id " + id);
    ids.add(id);
    const out = { id, name: String(s.name || ("Stop " + (i + 1))), ...latlon(s, "stops[" + i + "]") };
    if (s.note) out.note = String(s.note);
    if (s.stay_nights != null) out.stay_nights = num(s.stay_nights, "stay_nights");
    return out;
  });
  const given = new Map();
  for (const [i, l] of (input.legs || []).entries()) {
    if (!l) continue;
    const key = l.from && l.to ? l.from + ">" + l.to : (t.stops[i] && t.stops[i + 1] ? t.stops[i].id + ">" + t.stops[i + 1].id : null);
    if (key) given.set(key, l);
  }
  t.legs = buildLegs(t.stops, given, true);
  if (input.routing) Object.assign(t.routing, pick(input.routing, ["provider", "profile", "server"]));
  if (input.map) Object.assign(t.map, input.map);
  if (input.callouts) {
    const c = Array.isArray(input.callouts) ? { items: input.callouts } : input.callouts;
    t.callouts.enabled = c.enabled !== false;
    t.callouts.items = (c.items || []).map((it, i) => normalizeCallout(it, i));
  }
  if (input.extensions && typeof input.extensions === "object") t.extensions = input.extensions;
  return t;
}

export function normalizeCallout(it, i = 0) {
  const where = "callouts.items[" + i + "]";
  if (!it.title) throw new Error(where + ".title is required");
  const out = {
    id: String(it.id || newId("c")), title: String(it.title), ...latlon(it, where),
    visible: it.visible !== false,
  };
  if (it.kind) out.kind = String(it.kind);
  if (it.caption) out.caption = String(it.caption);
  if (it.image && it.image.url) {
    out.image = { url: String(it.image.url) };
    for (const k of ["credit", "license", "license_url", "source_url"]) if (it.image[k]) out.image[k] = String(it.image[k]);
  }
  if (it.source) out.source = String(it.source);
  if (it.wikidata) out.wikidata = String(it.wikidata);
  if (it.wikipedia) out.wikipedia = String(it.wikipedia);
  return out;
}

// Rebuild legs between consecutive stops, keeping via points/geometry for legs whose endpoints still match.
export function buildLegs(stops, prevByKey, strict = false) {
  const legs = [];
  for (let i = 0; i + 1 < stops.length; i++) {
    const from = stops[i].id, to = stops[i + 1].id, prev = prevByKey.get(from + ">" + to);
    const leg = { from, to, via: [] };
    if (prev) {
      leg.via = (prev.via || []).map((v, j) => { const p = latlon(v, "legs[" + i + "].via[" + j + "]"); if (v.note) p.note = String(v.note); return p; });
      if (prev.geometry && prev.geometry.polyline) leg.geometry = { ...prev.geometry };
      if (prev.distance_m != null) leg.distance_m = prev.distance_m;
      if (prev.duration_s != null) leg.duration_s = prev.duration_s;
    }
    legs.push(leg);
  }
  return legs;
}

export function legKey(trip, i) {
  const l = trip.legs[i], s = trip.stops.find(x => x.id === l.from), e = trip.stops.find(x => x.id === l.to);
  return [s, ...l.via, e].map(p => p.lat.toFixed(5) + "," + p.lon.toFixed(5)).join(";") + "|" + trip.routing.provider + "|" + trip.routing.profile;
}

export function serializeTrip(trip) { return JSON.stringify(trip, null, 2); }

// Google encoded polyline, precision 5. coords: [[lon,lat],...]
export function encodePolyline(coords, precision = 5) {
  const f = 10 ** precision; let out = "", pLat = 0, pLon = 0;
  const enc = v => { v = v < 0 ? ~(v << 1) : v << 1; let s = ""; while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
  for (const [lon, lat] of coords) { const a = Math.round(lat * f), b = Math.round(lon * f); out += enc(a - pLat) + enc(b - pLon); pLat = a; pLon = b; }
  return out;
}
export function decodePolyline(str, precision = 5) {
  const f = 10 ** precision, coords = []; let i = 0, lat = 0, lon = 0;
  const dec = () => { let r = 0, s = 0, b; do { b = str.charCodeAt(i++) - 63; r |= (b & 0x1f) << s; s += 5; } while (b >= 0x20); return r & 1 ? ~(r >> 1) : r >> 1; };
  while (i < str.length) { lat += dec(); lon += dec(); coords.push([lon / f, lat / f]); }
  return coords;
}
// Douglas-Peucker in degrees (fine for display at these scales).
export function simplify(coords, tol = 0.0002) {
  if (coords.length < 3) return coords.slice();
  const keep = new Uint8Array(coords.length); keep[0] = keep[coords.length - 1] = 1;
  const stack = [[0, coords.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let md = 0, mi = -1;
    const [x1, y1] = coords[a], [x2, y2] = coords[b], dx = x2 - x1, dy = y2 - y1, L = dx * dx + dy * dy || 1e-18;
    for (let k = a + 1; k < b; k++) {
      const [x, y] = coords[k]; let t = ((x - x1) * dx + (y - y1) * dy) / L; t = Math.max(0, Math.min(1, t));
      const ex = x1 + t * dx - x, ey = y1 + t * dy - y, d = ex * ex + ey * ey;
      if (d > md) { md = d; mi = k; }
    }
    if (mi > 0 && md > tol * tol) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  return coords.filter((_, k) => keep[k]);
}
function pick(o, keys) { const r = {}; for (const k of keys) if (o[k] != null) r[k] = o[k]; return r; }
