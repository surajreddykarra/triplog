// Basemap registry. Each basemap = { id, label, layers: [{url, attribution, maxZoom, opacity?}] }.
// Register more with basemaps.register({...}).
const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services/";
const esriAttr = "Tiles &copy; Esri &mdash; Esri, HERE, Garmin, FAO, NOAA, USGS, &copy; OpenStreetMap contributors";
const list = [
  { id: "dark", label: "Dark", layers: [
    { url: ESRI + "Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}", attribution: esriAttr, maxZoom: 16 },
    { url: ESRI + "Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}", attribution: "", maxZoom: 16 } ] },
  { id: "light", label: "Light", layers: [
    { url: ESRI + "Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}", attribution: esriAttr, maxZoom: 16 },
    { url: ESRI + "Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}", attribution: "", maxZoom: 16 } ] },
  { id: "topo", label: "Terrain (Esri Topo)", layers: [
    { url: ESRI + "World_Topo_Map/MapServer/tile/{z}/{y}/{x}", attribution: "Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ, TomTom, USGS, &copy; OpenStreetMap contributors", maxZoom: 18 } ] },
  { id: "opentopo", label: "Terrain (OpenTopoMap)", layers: [
    { url: "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", attribution: "Map data &copy; OpenStreetMap contributors, SRTM | Style &copy; OpenTopoMap (CC-BY-SA)", maxZoom: 17, subdomains: "abc" } ] },
  { id: "satellite", label: "Satellite", layers: [
    { url: ESRI + "World_Imagery/MapServer/tile/{z}/{y}/{x}", attribution: "Imagery &copy; Esri, Maxar, Earthstar Geographics, and the GIS User Community", maxZoom: 18 },
    { url: ESRI + "Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}", attribution: "", maxZoom: 18 } ] },
  { id: "osm", label: "OpenStreetMap", layers: [
    { url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png", attribution: "&copy; OpenStreetMap contributors", maxZoom: 19 } ] },
];
const byId = new Map(list.map(b => [b.id, b]));
export const basemaps = {
  register(b) { if (!byId.has(b.id)) list.push(b); byId.set(b.id, b); },
  list() { return list.slice(); },
  get(id) { return byId.get(id) || byId.get("dark"); },
  // Leaflet glue: returns a layerGroup for the basemap.
  toLeaflet(L, id) {
    const b = this.get(id);
    return L.layerGroup(b.layers.map(l => L.tileLayer(l.url, { attribution: l.attribution, maxZoom: l.maxZoom || 18, subdomains: l.subdomains || "abc", opacity: l.opacity ?? 1, crossOrigin: true })));
  }
};
