// Forward geocoder for as-you-type suggestions. Photon (Komoot) is built for this;
// the public Nominatim server disallows autocomplete. India-biased, not India-only.
// Interface matches nominatim.search: search(q) -> [{name, lat, lon, label}]
const BASE = "https://photon.komoot.io/api/";
let abort = null;

export function isAbortError(e) { return !!e && (e.name === "AbortError" || e.code === 20); }

function placeName(p) {
  if (p.housenumber && p.street) return p.housenumber + " " + p.street;
  return p.name || p.street || p.city || p.district || p.state || "Place";
}
function placeLabel(p) {
  const street = p.housenumber && p.street ? p.housenumber + " " + p.street : p.street;
  const parts = [p.name, street, p.district, p.city, p.county, p.state, p.country];
  return parts.filter((v, i) => v && parts.indexOf(v) === i).join(", ");
}

export const photon = {
  id: "photon",
  async search(q) {
    const query = String(q || "").trim();
    if (!query) return [];
    abort?.abort();
    const ctrl = new AbortController();
    abort = ctrl;
    const url = BASE + "?q=" + encodeURIComponent(query) + "&limit=6&lang=en&lat=22.5&lon=79&location_bias_scale=0.6";
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) throw new Error("search failed (" + r.status + ")");
    const j = await r.json();
    return (j.features || []).map(f => {
      const p = f.properties || {};
      const [lon, lat] = f.geometry?.coordinates || [];
      const name = placeName(p);
      return { name, label: placeLabel(p) || name, lat: +lat, lon: +lon };
    }).filter(x => Number.isFinite(x.lat) && Number.isFinite(x.lon));
  }
};
