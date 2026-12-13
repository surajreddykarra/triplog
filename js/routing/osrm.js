// Routing provider: OSRM (OpenStreetMap data).
// Router interface (any provider must implement this):
//   router.id            string
//   router.route(points: [{lat, lon}], opts) -> Promise<{ coords: [[lon,lat],...], distance_m, duration_s }>
// points = [from, ...via, to] for ONE leg. Keep providers stateless so they can run in browser or Node.

export const DEFAULT_OSRM = "https://router.project-osrm.org";

export function createOsrmRouter({ server = DEFAULT_OSRM, profile = "driving", fetchFn } = {}) {
  const f = fetchFn || globalThis.fetch.bind(globalThis);
  return {
    id: "osrm",
    server, profile,
    async route(points) {
      if (points.length < 2) throw new Error("need at least 2 points");
      const coordStr = points.map(p => (+p.lon).toFixed(6) + "," + (+p.lat).toFixed(6)).join(";");
      const url = server.replace(/\/$/, "") + "/route/v1/" + profile + "/" + coordStr +
        "?overview=full&geometries=geojson&steps=false&continue_straight=false";
      let lastErr;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const r = await f(url);
          if (r.status === 429) { await sleep(1200 * (attempt + 1)); continue; }
          const j = await r.json();
          if (j.code !== "Ok" || !j.routes || !j.routes.length) throw new Error("OSRM: " + (j.message || j.code));
          const rt = j.routes[0];
          return { coords: rt.geometry.coordinates, distance_m: Math.round(rt.distance), duration_s: Math.round(rt.duration) };
        } catch (e) { lastErr = e; await sleep(800 * (attempt + 1)); }
      }
      throw lastErr || new Error("OSRM failed");
    }
  };
}

// Fallback router: straight lines (offline / tests).
export function createStraightRouter() {
  return {
    id: "straight",
    async route(points) {
      const coords = points.map(p => [p.lon, p.lat]);
      let d = 0; for (let i = 1; i < coords.length; i++) d += haversine(coords[i - 1], coords[i]);
      return { coords, distance_m: Math.round(d), duration_s: Math.round(d / 16) };
    }
  };
}

export function haversine(a, b) {
  const R = 6371000, toR = Math.PI / 180;
  const dLat = (b[1] - a[1]) * toR, dLon = (b[0] - a[0]) * toR;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * toR) * Math.cos(b[1] * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
