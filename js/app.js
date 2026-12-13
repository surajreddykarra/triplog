import { emptyTrip, normalizeTrip, normalizeCallout, buildLegs, legKey, serializeTrip, encodePolyline, decodePolyline, simplify, newId } from "./core/trip-format.js";
import { createHooks, createPluginRegistry } from "./core/hooks.js";
import { routers } from "./routing/index.js";
import { geocoder } from "./geocode/nominatim.js";
import { basemaps } from "./map/basemaps.js";
import { createCalloutLayer } from "./callouts/layer.js";
import { calloutProviders } from "./callouts/providers.js";
import { planShots } from "./camera/shots.js";

const L = window.L;
const $ = s => document.querySelector(s);
const hooks = createHooks();
let trip = emptyTrip();
let routeLegs = [];          // [{coords, distance_m, duration_s}] aligned with trip.legs
let clickMode = "stop";      // "stop" | "via" | "callout" | "none"
let pendingCallout = null;   // draft waiting for a map click

const map = L.map("map", { zoomControl: true, worldCopyJump: true, preferCanvas: false }).setView([18.5, 76.5], 6);
let baseLayer = null;
const routeGroup = L.layerGroup().addTo(map);
const markerGroup = L.layerGroup().addTo(map);
const callouts = createCalloutLayer(L, map);

// ---------- basemap ----------
function setBasemap(id, record = true) {
  if (baseLayer) map.removeLayer(baseLayer);
  baseLayer = basemaps.toLeaflet(L, id).addTo(map);
  document.body.dataset.basemap = basemaps.get(id).id;
  $("#basemap").value = basemaps.get(id).id;
  if (record) { trip.map.basemap = basemaps.get(id).id; changed(); }
  hooks.emit("basemap:changed", id);
}
$("#basemap").innerHTML = basemaps.list().map(b => '<option value="' + b.id + '">' + b.label + "</option>").join("");
$("#basemap").onchange = e => setBasemap(e.target.value);

// ---------- status ----------
let statusTimer;
function status(msg, kind = "") { const el = $("#status"); el.textContent = msg; el.className = kind; clearTimeout(statusTimer); if (msg && kind !== "busy") statusTimer = setTimeout(() => { el.textContent = ""; }, 5000); }

// ---------- routing ----------
let routeSeq = 0;
async function routeAll() {
  const seq = ++routeSeq;
  const router = (() => { try { return routers.create(trip.routing); } catch (e) { status(e.message, "err"); return routers.create({ provider: "straight" }); } })();
  const legs = trip.legs.map(() => null);
  if (trip.legs.length) status("Routing " + trip.legs.length + " leg(s)…", "busy");
  let failed = 0;
  for (let i = 0; i < trip.legs.length; i++) {
    const leg = trip.legs[i], key = legKey(trip, i);
    if (leg.geometry && leg.geometry.key === key && leg.geometry.polyline) {
      legs[i] = { coords: decodePolyline(leg.geometry.polyline), distance_m: leg.distance_m, duration_s: leg.duration_s, cached: true };
      continue;
    }
    const s = trip.stops.find(x => x.id === leg.from), e = trip.stops.find(x => x.id === leg.to);
    try {
      const r = await router.route([s, ...leg.via, e]);
      if (seq !== routeSeq) return;
      legs[i] = r;
      leg.distance_m = r.distance_m; leg.duration_s = r.duration_s;
      leg.geometry = { key, polyline: encodePolyline(simplify(r.coords, 0.0002)) };
    } catch (err) {
      failed++;
      const coords = [s, ...leg.via, e].map(p => [p.lon, p.lat]);
      legs[i] = { coords, distance_m: null, duration_s: null, failed: true };
    }
  }
  if (seq !== routeSeq) return;
  routeLegs = legs;
  drawRoute();
  status(failed ? failed + " leg(s) could not be routed (drawn straight)" : (trip.legs.length ? "Route ready" : ""), failed ? "err" : "");
  renderSidebar();
  hooks.emit("route:updated", { trip, legs: routeLegs });
}

// ---------- drawing ----------
function drawRoute() {
  routeGroup.clearLayers();
  routeLegs.forEach((leg, i) => {
    if (!leg) return;
    const ll = leg.coords.map(([lon, lat]) => [lat, lon]);
    L.polyline(ll, { className: "route-casing", weight: 9, opacity: 1, interactive: false }).addTo(routeGroup);
    L.polyline(ll, { className: "route-line" + (leg.failed ? " failed" : ""), weight: 4.5, opacity: 1 })
      .on("click", ev => { if (clickMode === "via") { L.DomEvent.stop(ev); addVia(ev.latlng, i); } })
      .addTo(routeGroup);
  });
  drawMarkers();
}
function drawMarkers() {
  markerGroup.clearLayers();
  trip.stops.forEach((s, i) => {
    const kind = i === 0 ? "start" : i === trip.stops.length - 1 ? "end" : "mid";
    const icon = L.divIcon({ className: "stop-icon", html: '<div class="stop stop-' + kind + '"><span>' + (i + 1) + '</span><b>' + esc(s.name) + "</b></div>", iconSize: [0, 0] });
    L.marker([s.lat, s.lon], { icon, draggable: true, title: s.name })
      .on("dragend", e => { const p = e.target.getLatLng(); s.lat = +p.lat.toFixed(6); s.lon = +p.lng.toFixed(6); changed(true); })
      .addTo(markerGroup);
  });
  trip.legs.forEach((leg, li) => leg.via.forEach((v, vi) => {
    const icon = L.divIcon({ className: "via-icon", html: '<div class="via" title="Route point (drag to move, click to remove)"></div>', iconSize: [14, 14], iconAnchor: [7, 7] });
    L.marker([v.lat, v.lon], { icon, draggable: true })
      .on("dragend", e => { const p = e.target.getLatLng(); v.lat = +p.lat.toFixed(6); v.lon = +p.lng.toFixed(6); changed(true); })
      .on("click", () => { if (confirm("Remove this route point?")) { leg.via.splice(vi, 1); changed(true); } })
      .addTo(markerGroup);
  }));
}
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---------- edits ----------
function rebuildLegs() {
  const prev = new Map(trip.legs.map(l => [l.from + ">" + l.to, l]));
  trip.legs = buildLegs(trip.stops, prev);
}
function changed(reroute = false) {
  if (reroute) { rebuildLegs(); routeAll(); }
  renderSidebar();
  callouts.render(trip.callouts);
  try { localStorage.setItem("roadtrip-map:last", serializeTrip(trip)); } catch {}
  hooks.emit("trip:changed", trip);
}
function addStop(p, name) {
  trip.stops.push({ id: newId("s"), name: name || "Stop " + (trip.stops.length + 1), lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6) });
  changed(true);
}
// Project point onto polyline -> {dist2, along}
function project(coords, lat, lon) {
  let best = { d: Infinity, along: 0 }, acc = 0;
  for (let k = 1; k < coords.length; k++) {
    const [x1, y1] = coords[k - 1], [x2, y2] = coords[k], dx = x2 - x1, dy = y2 - y1, L2 = dx * dx + dy * dy || 1e-18;
    let t = ((lon - x1) * dx + (lat - y1) * dy) / L2; t = Math.max(0, Math.min(1, t));
    const ex = x1 + t * dx - lon, ey = y1 + t * dy - lat, d = ex * ex + ey * ey, seg = Math.sqrt(L2);
    if (d < best.d) best = { d, along: acc + t * seg };
    acc += seg;
  }
  return best;
}
function addVia(latlng, legIndex) {
  if (!trip.legs.length) { status("Add at least two stops first", "err"); return; }
  const lat = +latlng.lat.toFixed(6), lon = +latlng.lng.toFixed(6);
  if (legIndex == null) {
    let bd = Infinity; legIndex = 0;
    routeLegs.forEach((l, i) => { if (!l) return; const p = project(l.coords, lat, lon); if (p.d < bd) { bd = p.d; legIndex = i; } });
  }
  const leg = trip.legs[legIndex], coords = routeLegs[legIndex]?.coords;
  if (coords) {
    const a = project(coords, lat, lon).along;
    const idx = leg.via.findIndex(v => project(coords, v.lat, v.lon).along > a);
    leg.via.splice(idx < 0 ? leg.via.length : idx, 0, { lat, lon });
  } else leg.via.push({ lat, lon });
  status("Route point added to leg " + (legIndex + 1));
  changed(true);
}
map.on("click", async e => {
  if (clickMode === "stop") {
    const name = await geocoder.reverse(e.latlng.lat, e.latlng.lng);
    addStop({ lat: e.latlng.lat, lon: e.latlng.lng }, name);
  } else if (clickMode === "via") addVia(e.latlng);
  else if (clickMode === "callout" && pendingCallout) {
    pendingCallout.lat = e.latlng.lat; pendingCallout.lon = e.latlng.lng; finishCallout();
  }
});
function setMode(m) {
  clickMode = m;
  document.querySelectorAll("[data-mode]").forEach(b => b.classList.toggle("on", b.dataset.mode === m));
  map.getContainer().style.cursor = m === "none" ? "" : "crosshair";
}
document.querySelectorAll("[data-mode]").forEach(b => b.onclick = () => setMode(b.dataset.mode));

// ---------- search ----------
async function doSearch() {
  const q = $("#search").value.trim(); if (!q) return;
  status("Searching…", "busy");
  try {
    const res = await geocoder.search(q);
    $("#results").innerHTML = res.map((r, i) => '<li data-i="' + i + '" title="' + esc(r.label) + '"><b>' + esc(r.name) + "</b> <small>" + esc(r.label) + "</small></li>").join("") || "<li class=muted>No results</li>";
    $("#results").querySelectorAll("li[data-i]").forEach(li => li.onclick = () => { const r = res[+li.dataset.i]; addStop(r, r.name); $("#results").innerHTML = ""; $("#search").value = ""; map.panTo([r.lat, r.lon]); });
    status("");
  } catch (e) { status(e.message, "err"); }
}
$("#search").addEventListener("keydown", e => { if (e.key === "Enter") doSearch(); });
$("#searchBtn").onclick = doSearch;

// ---------- sidebar ----------
const fmtKm = m => m == null ? "–" : (m / 1000).toFixed(0) + " km";
const fmtH = s => s == null ? "" : Math.floor(s / 3600) + "h " + String(Math.round(s % 3600 / 60)).padStart(2, "0") + "m";
function renderSidebar() {
  $("#title").value = trip.title;
  const ul = $("#stops"); ul.innerHTML = "";
  trip.stops.forEach((s, i) => {
    const li = document.createElement("li"); li.className = "stop-row";
    li.innerHTML = '<span class="n">' + (i + 1) + '</span><input value="' + esc(s.name) + '" aria-label="Stop name">' +
      '<button title="Move up" data-a="up">↑</button><button title="Move down" data-a="down">↓</button><button title="Remove" data-a="del">✕</button>';
    li.querySelector("input").onchange = e => { s.name = e.target.value; drawMarkers(); changed(); };
    li.querySelectorAll("button").forEach(b => b.onclick = () => {
      const a = b.dataset.a;
      if (a === "del") trip.stops.splice(i, 1);
      if (a === "up" && i > 0) [trip.stops[i - 1], trip.stops[i]] = [trip.stops[i], trip.stops[i - 1]];
      if (a === "down" && i < trip.stops.length - 1) [trip.stops[i + 1], trip.stops[i]] = [trip.stops[i], trip.stops[i + 1]];
      changed(true);
    });
    ul.appendChild(li);
    if (i < trip.legs.length) {
      const leg = trip.legs[i], rl = routeLegs[i];
      const lg = document.createElement("li"); lg.className = "leg-row";
      lg.innerHTML = "<span>" + fmtKm(leg.distance_m) + " · " + fmtH(leg.duration_s) + "</span>" +
        (leg.via.length ? '<span class="via-count">' + leg.via.length + ' route pt' + (leg.via.length > 1 ? "s" : "") + ' <button data-clear>clear</button></span>' : "") +
        (rl && rl.failed ? '<span class="err">not routed</span>' : "");
      const c = lg.querySelector("[data-clear]"); if (c) c.onclick = () => { leg.via = []; changed(true); };
      ul.appendChild(lg);
    }
  });
  const tot = trip.legs.reduce((a, l) => a + (l.distance_m || 0), 0), dur = trip.legs.reduce((a, l) => a + (l.duration_s || 0), 0);
  $("#totals").textContent = trip.legs.length ? "Total " + fmtKm(tot) + " · " + fmtH(dur) + " driving" : "Add stops by searching or clicking the map.";
  // callouts
  $("#coMaster").checked = trip.callouts.enabled !== false;
  const cl = $("#coList"); cl.innerHTML = "";
  trip.callouts.items.forEach((it, i) => {
    const li = document.createElement("li");
    li.innerHTML = '<label><input type="checkbox" ' + (it.visible !== false ? "checked" : "") + ' data-co="' + esc(it.id) + '"> ' + esc(it.title) + "</label>" +
      (it.image?.url ? '<img src="' + esc(it.image.url) + '" referrerpolicy="no-referrer" alt="">' : "") +
      '<button title="Zoom to" data-z>Go</button><button title="Delete callout" data-d>✕</button>';
    li.querySelector("input").onchange = e => { it.visible = e.target.checked; changed(); hooks.emit("callouts:changed", trip.callouts); };
    li.querySelector("[data-z]").onclick = () => map.flyTo([it.lat, it.lon], Math.max(map.getZoom(), 9));
    li.querySelector("[data-d]").onclick = () => { if (confirm("Delete callout '" + it.title + "'?")) { trip.callouts.items.splice(i, 1); changed(); } };
    cl.appendChild(li);
  });
  cl.classList.toggle("disabled", trip.callouts.enabled === false);
  const prov = calloutProviders.list();
  $("#coProviders").innerHTML = prov.map(p => '<button data-p="' + esc(p.id) + '">' + esc(p.label || p.id) + "</button>").join("");
  $("#coProviders").querySelectorAll("button").forEach(b => b.onclick = () => runProvider(b.dataset.p));
}
$("#title").onchange = e => { trip.title = e.target.value; changed(); };
$("#coMaster").onchange = e => { trip.callouts.enabled = e.target.checked; changed(); hooks.emit("callouts:changed", trip.callouts); };

// ---------- callout add form ----------
$("#coAdd").onclick = async () => {
  const f = k => $("#cof-" + k).value.trim();
  if (!f("title")) { status("Callout needs a title", "err"); return; }
  pendingCallout = { title: f("title"), caption: f("caption") || undefined, source: "manual",
    image: f("url") ? { url: f("url"), credit: f("credit") || undefined, license: f("license") || undefined, source_url: f("src") || undefined } : undefined };
  const place = f("place");
  if (place) {
    try { const r = (await geocoder.search(place))[0]; if (!r) throw new Error("Place not found"); pendingCallout.lat = r.lat; pendingCallout.lon = r.lon; finishCallout(); }
    catch (e) { status(e.message, "err"); }
  } else { setMode("callout"); status("Click the map where the callout should point", "busy"); }
};
function finishCallout() {
  try {
    const it = normalizeCallout(pendingCallout, trip.callouts.items.length);
    trip.callouts.items.push(it); pendingCallout = null;
    document.querySelectorAll("#coForm input").forEach(i => i.value = "");
    setMode("none"); status("Callout added"); changed(); hooks.emit("callouts:changed", trip.callouts);
  } catch (e) { status(e.message, "err"); }
}
async function runProvider(id) {
  const p = calloutProviders.get(id); if (!p) return;
  status("Asking " + (p.label || id) + "…", "busy");
  try {
    const all = routeLegs.flatMap(l => l ? l.coords : []);
    const items = await p.suggest({ trip, routeCoords: all, max: 6 });
    const have = new Set(trip.callouts.items.map(x => x.title.toLowerCase()));
    let added = 0;
    for (const raw of items) { if (trip.callouts.items.length >= 12) break; const it = normalizeCallout({ source: "auto:" + id, ...raw }); if (have.has(it.title.toLowerCase())) continue; trip.callouts.items.push(it); added++; }
    status(added + " callout(s) suggested"); changed();
  } catch (e) { status(e.message, "err"); }
}

// ---------- import / export ----------
function loadTrip(input, label = "trip") {
  try {
    trip = normalizeTrip(input); routeLegs = [];
    setBasemap(trip.map.basemap, false);
    status("Loaded " + label);
    changed(); routeAll().then(fit);
    hooks.emit("trip:loaded", trip);
    return true;
  } catch (e) { status("Import failed: " + e.message, "err"); return false; }
}
function fit() {
  const pts = [...routeLegs.flatMap(l => l ? l.coords.map(([lo, la]) => [la, lo]) : []), ...trip.stops.map(s => [s.lat, s.lon])];
  if (pts.length) map.fitBounds(L.latLngBounds(pts), { padding: [40, 40] });
}
$("#exportBtn").onclick = () => {
  const blob = new Blob([serializeTrip(trip)], { type: "application/json" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
  a.download = (trip.title || "trip").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") + ".roadtrip.json";
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  status("Exported");
};
$("#copyBtn").onclick = async () => { try { await navigator.clipboard.writeText(serializeTrip(trip)); status("JSON copied"); } catch { status("Clipboard blocked; use Export", "err"); } };
$("#importBtn").onclick = () => $("#file").click();
$("#file").onchange = async e => { const f = e.target.files[0]; if (f) loadTrip(await f.text(), f.name); e.target.value = ""; };
$("#pasteBtn").onclick = () => { const t = prompt("Paste trip JSON"); if (t) loadTrip(t, "pasted JSON"); };
$("#exampleBtn").onclick = async () => loadTrip(await (await fetch("examples/hyd-mumbai-goa.json")).text(), "example");
$("#newBtn").onclick = () => { if (confirm("Start a new empty trip?")) loadTrip(emptyTrip(), "new trip"); };
$("#rerouteBtn").onclick = () => { trip.legs.forEach(l => delete l.geometry); routeAll(); };
document.addEventListener("dragover", e => e.preventDefault());
document.addEventListener("drop", async e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) loadTrip(await f.text(), f.name); });

// ---------- public API for agents / later layers ----------
const plugins = createPluginRegistry(() => ({ map, L, hooks, getTrip: () => trip, setTrip: t => loadTrip(t, "plugin"), getRouteLegs: () => routeLegs, routers, basemaps, callouts: calloutProviders, planShots }));
window.RoadTrip = {
  version: 1, hooks, map, routers, basemaps, calloutProviders, planShots,
  registerPlugin: p => plugins.register(p),
  getTrip: () => JSON.parse(serializeTrip(trip)),
  getRouteLegs: () => routeLegs,
  loadTrip: (t) => loadTrip(t, "API"),
  setBasemap: id => setBasemap(id),
  setCalloutsEnabled: on => { trip.callouts.enabled = !!on; changed(); },
  setCalloutVisible: (id, on) => { const it = trip.callouts.items.find(x => x.id === id); if (it) { it.visible = !!on; changed(); } },
  addVia: (lat, lon, legIndex) => addVia({ lat, lng: lon }, legIndex),
  routeAll, fit,
  calloutCount: () => callouts.count(),
};

// ---------- boot ----------
setMode("stop");
const params = new URLSearchParams(location.search);
(async () => {
  const src = params.get("trip");
  if (src) { try { const r = await fetch(src); if (!r.ok) throw new Error(r.status); return loadTrip(await r.text(), src); } catch (e) { status("Could not load " + src + ": " + e.message, "err"); } }
  if (params.has("example")) return $("#exampleBtn").click();
  const last = localStorage.getItem("roadtrip-map:last");
  if (last && loadTrip(last, "last session")) return;
  setBasemap(trip.map.basemap, false); renderSidebar();
})();
window.dispatchEvent(new Event("roadtrip:ready"));
