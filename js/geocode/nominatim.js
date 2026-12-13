// Geocoder: Nominatim (OpenStreetMap). Interface: search(q) -> [{name, lat, lon, label}], reverse(lat, lon) -> name|null
const BASE = "https://nominatim.openstreetmap.org";
export const geocoder = {
  id: "nominatim",
  async search(q) {
    const r = await fetch(BASE + "/search?format=jsonv2&limit=6&q=" + encodeURIComponent(q));
    if (!r.ok) throw new Error("search failed (" + r.status + ")");
    return (await r.json()).map(x => ({ name: x.name || x.display_name.split(",")[0], label: x.display_name, lat: +x.lat, lon: +x.lon }));
  },
  async reverse(lat, lon) {
    try {
      const r = await fetch(BASE + "/reverse?format=jsonv2&zoom=10&lat=" + lat + "&lon=" + lon);
      if (!r.ok) return null; const j = await r.json();
      const a = j.address || {};
      return a.city || a.town || a.village || a.county || a.state_district || j.name || null;
    } catch { return null; }
  }
};
