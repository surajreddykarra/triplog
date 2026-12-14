import { emptyCollection, normalizeCollection, normalizeCallout, buildLegs, legKey, serializeCollection, encodePolyline, decodePolyline, simplify, newId, PALETTE, FORMAT } from "./core/trip-format.js";
import { createHooks, createPluginRegistry } from "./core/hooks.js";
import { routers } from "./routing/index.js";
import { geocoder, isAbortError } from "./geocode/index.js";
import { basemaps } from "./map/basemaps.js";
import { pickVisibleLabels } from "./map/labels.js";
import { createCalloutLayer } from "./callouts/layer.js";
import { calloutProviders } from "./callouts/providers.js";
import { planShots } from "./camera/shots.js";

const L = window.L;
const $ = s => document.querySelector(s);
const hooks = createHooks();
const STORE = "roadtrip-map:collection";
const OLD_STORE = "roadtrip-map:last";
const LIGHT_BASES = new Set(["light", "topo", "opentopo", "osm"]);

let collection = emptyCollection();
const legCache = new Map();     // trip id -> [{coords, distance_m, duration_s}]
let routeLegs = [];             // cache for the active trip (plugins / via placement)
let clickMode = "stop";        // "stop" | "via" | "callout" | "none"
let pendingCallout = null;
let sorter = null;
let showVias = true;
let shimmer = false;
let hoverTripId = null;
let hotStopId = null;
let hotLegIndex = null;
let legLines = [];
let previewPin = null;

const map = L.map("map", { zoomControl: false, worldCopyJump: true, preferCanvas: false }).setView([18.5, 76.5], 6);
L.control.zoom({ position: "topright" }).addTo(map);
let baseLayer = null;
const routeGroup = L.layerGroup().addTo(map);
const markerGroup = L.layerGroup().addTo(map);
const callouts = createCalloutLayer(L, map);

function active() { return collection.trips.find(t => t.id === collection.active) || collection.trips[0]; }
function visibleTrips() { return collection.view === "all" ? collection.trips : [active()]; }
function lightBase() { return LIGHT_BASES.has(document.body.dataset.basemap); }

// ---------- basemap ----------
function setBasemap(id, record = true) {
  if (baseLayer) map.removeLayer(baseLayer);
  baseLayer = basemaps.toLeaflet(L, id).addTo(map);
  document.body.dataset.basemap = basemaps.get(id).id;
  $("#basemap").value = basemaps.get(id).id;
  hooks.emit("basemap:changed", id);
  if (record) { collection.map.basemap = basemaps.get(id).id; changed(false); }
}
$("#basemap").innerHTML = basemaps.list().map(b => '<option value="' + b.id + '">' + b.label + "</option>").join("");
$("#basemap").onchange = e => setBasemap(e.target.value);

// ---------- status ----------
let statusTimer;
function status(msg, kind = "") { const el = $("#status"); el.textContent = msg; el.className = kind; clearTimeout(statusTimer); if (msg && kind !== "busy") statusTimer = setTimeout(() => { el.textContent = ""; }, 5000); }

function persist() { try { localStorage.setItem(STORE, serializeCollection(collection)); } catch {} }

// ---------- routing ----------
let routeSeq = 0;
async function routeTrip(t, seq) {
  const router = (() => { try { return routers.create(t.routing); } catch (e) { status(e.message, "err"); return routers.create({ provider: "straight" }); } })();
  const legs = t.legs.map(() => null);
  let failed = 0;
  for (let i = 0; i < t.legs.length; i++) {
    if (seq !== routeSeq) return null;
    const leg = t.legs[i], key = legKey(t, i);
    if (leg.geometry && leg.geometry.key === key && leg.geometry.polyline) {
      legs[i] = { coords: decodePolyline(leg.geometry.polyline), distance_m: leg.distance_m, duration_s: leg.duration_s, cached: true };
      continue;
    }
    const s = t.stops.find(x => x.id === leg.from), e = t.stops.find(x => x.id === leg.to);
    try {
      const r = await router.route([s, ...leg.via, e]);
      if (seq !== routeSeq) return null;
      legs[i] = r;
      leg.distance_m = r.distance_m; leg.duration_s = r.duration_s;
      leg.geometry = { key, polyline: encodePolyline(simplify(r.coords, 0.0002)) };
    } catch {
      failed++;
      const coords = [s, ...leg.via, e].map(p => [p.lon, p.lat]);
      legs[i] = { coords, distance_m: null, duration_s: null, failed: true };
    }
  }
  if (seq !== routeSeq) return null;
  legCache.set(t.id, legs);
  if (t.id === active().id) routeLegs = legs;
  return failed;
}
async function routeMany(trips) {
  const seq = ++routeSeq;
  const pending = trips.filter(t => t.legs.length);
  if (pending.length) status("Routing " + pending.reduce((n, t) => n + t.legs.length, 0) + " leg(s)…", "busy");
  let failed = 0;
  for (const t of trips) {
    const f = await routeTrip(t, seq);
    if (seq !== routeSeq || f == null) return;
    failed += f;
  }
  if (seq !== routeSeq) return;
  shimmer = false;
  drawAll();
  renderSidebar();
  renderCallouts();
  persist();
  status(failed ? failed + " leg(s) could not be routed (drawn straight)" : (pending.length ? "Route ready" : ""), failed ? "err" : "");
  hooks.emit("route:updated", { trip: active(), legs: routeLegs });
}
function routeAll() { return routeMany([active()]); }

// ---------- drawing ----------
function drawAll() {
  routeGroup.clearLayers();
  legLines = [];
  const trips = visibleTrips();
  const ordered = trips.filter(t => t.id !== active().id).concat([active()].filter(t => trips.includes(t)));
  const casingColor = lightBase() ? "#ffffff" : "#0b0c10";
  for (const t of ordered) {
    const legs = legCache.get(t.id) || [];
    const mine = t.id === active().id;
    legs.forEach((leg, i) => {
      if (!leg) return;
      const ll = leg.coords.map(([lon, lat]) => [lat, lon]);
      if (mine) L.polyline(ll, { color: casingColor, weight: 7, opacity: lightBase() ? 0.92 : 0.85, interactive: false }).addTo(routeGroup);
      const line = L.polyline(ll, {
        color: t.color,
        weight: mine ? 4 : 2.5,
        opacity: mine ? 1 : 0.3,
        dashArray: leg.failed ? "6 6" : null,
        className: "route-line" + (leg.failed ? " failed" : "")
      }).addTo(routeGroup);
      legLines.push({ tripId: t.id, index: i, line, mine });
      if (mine) bindActiveLine(line, i, t.color);
      else {
        line.bindTooltip(t.title, { sticky: true, className: "trip-tip", opacity: 1 });
        line.on("mouseover", () => { hoverTripId = t.id; applyPathStyles(); });
        line.on("mouseout", () => { if (hoverTripId === t.id) { hoverTripId = null; applyPathStyles(); } });
      }
    });
  }
  applyPathStyles();
  drawMarkers();
}
function applyPathStyles() {
  for (const l of legLines) {
    const raised = !l.mine && hoverTripId === l.tripId;
    let weight = l.mine ? 4 : 2.5;
    let opacity = l.mine ? 1 : raised ? 0.8 : (collection.view === "all" ? 0.3 : 1);
    if (l.mine && hotLegIndex != null) {
      if (l.index === hotLegIndex) weight = 5.5;
      else opacity = 0.28;
    }
    l.line.setStyle({ weight, opacity });
    l.line.getElement()?.classList.toggle("flow", !!(l.mine && hotLegIndex === l.index && !l.line.options.dashArray));
  }
}
function bindActiveLine(line, legIndex, color) {
  line.on("mousedown", ev => {
    L.DomEvent.stop(ev);
    map.dragging.disable();
    const p0 = map.latLngToContainerPoint(ev.latlng);
    let moved = false;
    const ghost = L.circleMarker(ev.latlng, { radius: 5, color, weight: 2, fillColor: "#111215", fillOpacity: 1, interactive: false }).addTo(map);
    const move = e => {
      if (p0.distanceTo(map.latLngToContainerPoint(e.latlng)) > 6) moved = true;
      ghost.setLatLng(e.latlng);
    };
    let done = false;
    const finish = latlng => {
      if (done) return;
      done = true;
      map.dragging.enable();
      map.off("mousemove", move);
      map.off("mouseup", up);
      ghost.remove();
      if (latlng && (moved || clickMode === "via")) addVia(latlng, legIndex);
    };
    const up = e => finish(e.latlng);
    map.on("mousemove", move);
    map.on("mouseup", up);
    window.addEventListener("mouseup", () => finish(ghost.getLatLng()), { once: true });
  });
}
function labelPriority(endpoint, zoom) { return endpoint ? 0 : zoom >= 7 ? 1 : 4; }
function drawMarkers() {
  markerGroup.clearLayers();
  const zoom = map.getZoom();
  for (const t of visibleTrips()) {
    const mine = t.id === active().id;
    const n = t.stops.length;
    t.stops.forEach((s, i) => {
      const endpoint = i === 0 || i === n - 1;
      const pri = labelPriority(endpoint, zoom);
      const hot = hotStopId === s.id;
      const html = '<div class="stop' + (hot ? " hot force-label" : "") + '" data-id="' + esc(s.id) + '" style="--c:' + t.color + '"><span>' + (i + 1) + '</span><b class="stop-label" data-sid="' + esc(s.id) + '" data-pri="' + pri + '" data-end="' + (endpoint ? "1" : "0") + '">' + esc(titleCase(s.name)) + "</b></div>";
      const marker = L.marker([s.lat, s.lon], { icon: L.divIcon({ className: "stop-icon", html, iconSize: [0, 0] }), draggable: mine, zIndexOffset: hot ? 900 : mine ? 400 : 100, keyboard: false });
      marker.on("mouseover", () => setHot(s.id, true));
      marker.on("mouseout", () => { if (hotStopId === s.id) setHot(null, false); });
      if (mine) marker.on("dragend", e => { const p = e.target.getLatLng(); s.lat = +p.lat.toFixed(6); s.lon = +p.lng.toFixed(6); changed(true); });
      else marker.on("click", () => setActive(t.id, true));
      marker.addTo(markerGroup);
    });
    t.legs.forEach(leg => leg.via.forEach((v, vi) => {
      const marker = L.marker([v.lat, v.lon], {
        icon: L.divIcon({ className: "via-icon" + (mine && clickMode === "via" ? " armed" : ""), html: '<div class="via" style="--c:' + t.color + '"></div>', iconSize: [8, 8], iconAnchor: [4, 4] }),
        draggable: mine, interactive: mine, keyboard: false
      });
      if (mine) {
        marker.on("mouseover", () => marker.getElement()?.classList.add("hot"));
        marker.on("mouseout", () => marker.getElement()?.classList.remove("hot"));
        marker.on("dragend", e => { const p = e.target.getLatLng(); v.lat = +p.lat.toFixed(6); v.lon = +p.lng.toFixed(6); changed(true); });
        marker.on("click", ev => { L.DomEvent.stopPropagation(ev); if (confirm("Remove this route point?")) { leg.via.splice(vi, 1); changed(true); } });
      }
      marker.addTo(markerGroup);
    }));
  }
  requestAnimationFrame(layoutLabels);
}
function layoutLabels() {
  const nodes = [...document.querySelectorAll(".stop-label")];
  const items = nodes.map(n => {
    const r = n.getBoundingClientRect();
    const force = !!n.closest(".stop")?.classList.contains("force-label");
    return { id: n.dataset.sid, priority: force ? -1 : +n.dataset.pri || 0, x: r.left - 3, y: r.top - 3, w: r.width + 6, h: r.height + 6, force };
  });
  const hidden = pickVisibleLabels(items);
  nodes.forEach(n => {
    const force = !!n.closest(".stop")?.classList.contains("force-label");
    n.classList.toggle("off", !force && hidden.has(n.dataset.sid));
  });
}
function setHot(id, scroll) {
  hotStopId = id;
  document.querySelectorAll(".stop-block").forEach(el => el.classList.toggle("hot", !!id && el.dataset.id === id));
  document.querySelectorAll(".leaflet-marker-pane .stop").forEach(el => {
    const on = !!id && el.dataset.id === id;
    el.classList.toggle("hot", on);
    el.classList.toggle("force-label", on);
  });
  if (id && scroll) document.querySelector('.stop-block[data-id="' + CSS.escape(id) + '"]')?.scrollIntoView({ block: "nearest" });
  layoutLabels();
}
map.on("zoomend", () => {
  const z = map.getZoom();
  document.querySelectorAll(".stop-label").forEach(n => { n.dataset.pri = labelPriority(n.dataset.end === "1", z); });
  layoutLabels();
});
map.on("moveend", layoutLabels);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const titleCase = s => String(s ?? "").replace(/[A-Za-z0-9]+(?:'[A-Za-z0-9]+)?/g, w => w.charAt(0).toUpperCase() + w.slice(1));

function renderCallouts() {
  const items = [];
  let enabled = false;
  for (const t of visibleTrips()) {
    if (t.callouts.enabled === false) continue;
    enabled = true;
    items.push(...t.callouts.items);
  }
  callouts.render({ enabled, items });
}

// ---------- edits ----------
function rebuildLegs(t) {
  const prev = new Map(t.legs.map(l => [l.from + ">" + l.to, l]));
  t.legs = buildLegs(t.stops, prev);
}
function changed(reroute = false) {
  const t = active();
  if (reroute) { shimmer = true; rebuildLegs(t); legCache.delete(t.id); if (t.id === active().id) routeLegs = []; }
  renderSidebar();
  renderCallouts();
  drawAll();
  persist();
  hooks.emit("trip:changed", t);
  hooks.emit("collection:changed", collection);
  if (reroute) routeMany([t]);
}
function addStop(p, name) {
  const t = active();
  t.stops.push({ id: newId("s"), name: name || "Stop " + (t.stops.length + 1), lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6) });
  changed(true);
}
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
  const t = active();
  if (!t.legs.length) { status("Add at least two stops first", "err"); return; }
  const lat = +latlng.lat.toFixed(6), lon = +latlng.lng.toFixed(6);
  if (legIndex == null) {
    let bd = Infinity; legIndex = 0;
    routeLegs.forEach((l, i) => { if (!l) return; const p = project(l.coords, lat, lon); if (p.d < bd) { bd = p.d; legIndex = i; } });
  }
  const leg = t.legs[legIndex], coords = routeLegs[legIndex]?.coords;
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
  document.body.dataset.mode = m;
  document.querySelectorAll("[data-mode]").forEach(b => b.classList.toggle("on", b.dataset.mode === m));
  document.querySelectorAll(".via-icon").forEach(el => el.classList.toggle("armed", m === "via"));
}
document.querySelectorAll("[data-mode]").forEach(b => b.onclick = () => setMode(b.dataset.mode));

// ---------- trips ----------
function nextColor() {
  const used = new Set(collection.trips.map(t => t.color));
  return PALETTE.find(c => !used.has(c)) || PALETTE[collection.trips.length % PALETTE.length];
}
function addTrip() {
  const t = {
    id: newId("t"), title: "Trip " + (collection.trips.length + 1), color: nextColor(),
    stops: [], legs: [],
    routing: { provider: "osrm", profile: "driving", server: "https://router.project-osrm.org" },
    callouts: { enabled: true, items: [] }, extensions: {}
  };
  collection.trips.push(t);
  collection.active = t.id;
  collection.view = "focus";
  legCache.set(t.id, []);
  routeLegs = [];
  changed(false);
  hooks.emit("trip:activated", t);
  status("Added " + t.title);
  return t.id;
}
function deleteTrip(id) {
  const t = collection.trips.find(x => x.id === id);
  if (!t || !confirm("Delete trip '" + t.title + "'?")) return;
  collection.trips = collection.trips.filter(x => x.id !== id);
  legCache.delete(id);
  if (!collection.trips.length) {
    const fresh = emptyCollection();
    collection.trips = fresh.trips;
    collection.active = fresh.active;
  } else if (!collection.trips.some(x => x.id === collection.active)) collection.active = collection.trips[0].id;
  routeLegs = legCache.get(collection.active) || [];
  changed(false);
  fit();
}
function setActive(id, keepView = false) {
  if (!collection.trips.some(t => t.id === id)) return;
  collection.active = id;
  if (!keepView) collection.view = "focus";
  routeLegs = legCache.get(id) || [];
  changed(false);
  hooks.emit("trip:activated", active());
  if (!legCache.has(id) && active().legs.length) routeMany([active()]).then(() => { if (!keepView) fit(); });
  else if (!keepView) fit();
}
function setView(view) {
  collection.view = view === "all" ? "all" : "focus";
  changed(false);
  const missing = visibleTrips().filter(t => t.legs.length && !legCache.has(t.id));
  const done = missing.length ? routeMany(missing) : Promise.resolve();
  done.then(fit);
}
function setDate(t, key, value) {
  t.dates = t.dates || {};
  if (value) t.dates[key] = value; else delete t.dates[key];
  if (!t.dates.start && !t.dates.end) delete t.dates;
  persist();
  hooks.emit("trip:changed", active());
}
function cycleColor(t) {
  const i = Math.max(0, PALETTE.indexOf(t.color));
  t.color = PALETTE[(i + 1) % PALETTE.length];
  changed(false);
}

// ---------- search ----------
let suggestTimer = 0, suggestItems = [], suggestHi = -1, suggestSeq = 0;
function hidePreview() { previewPin?.remove(); previewPin = null; }
function showPreview(r) {
  if (!r) { hidePreview(); return; }
  if (!previewPin) previewPin = L.circleMarker([r.lat, r.lon], { radius: 7, color: active().color, weight: 2, fillColor: "#111215", fillOpacity: 1, interactive: false }).addTo(map);
  previewPin.setLatLng([r.lat, r.lon]);
  previewPin.setStyle({ color: active().color });
}
function clearSuggest() {
  suggestSeq++;
  suggestItems = []; suggestHi = -1;
  hidePreview();
  const ul = $("#results"); ul.innerHTML = ""; ul.style.width = "";
  $("#search").setAttribute("aria-expanded", "false");
  $("#search").removeAttribute("aria-activedescendant");
}
function placeSuggest() {
  const r = $("#search").getBoundingClientRect();
  const ul = $("#results");
  ul.style.left = r.left + "px";
  ul.style.top = (r.bottom + 4) + "px";
  ul.style.width = r.width + "px";
}
function renderSuggest() {
  const ul = $("#results");
  placeSuggest();
  if (!suggestItems.length) {
    ul.innerHTML = '<li class="muted">No matches</li>';
    $("#search").setAttribute("aria-expanded", "true");
    return;
  }
  ul.innerHTML = suggestItems.map((r, i) => '<li role="option" id="sug-' + i + '" data-i="' + i + '" aria-selected="' + (i === suggestHi) + '" class="' + (i === suggestHi ? "on" : "") + '" title="' + esc(r.label) + '"><b>' + esc(r.name) + "</b> <small>" + esc(r.label) + "</small></li>").join("");
  $("#search").setAttribute("aria-expanded", "true");
  if (suggestHi >= 0) $("#search").setAttribute("aria-activedescendant", "sug-" + suggestHi);
  ul.querySelectorAll("li[data-i]").forEach(li => {
    li.onmousedown = e => e.preventDefault();
    li.onmouseenter = () => {
      suggestHi = +li.dataset.i;
      ul.querySelectorAll("li").forEach(n => { n.classList.toggle("on", n === li); n.setAttribute("aria-selected", n === li ? "true" : "false"); });
      showPreview(suggestItems[suggestHi]);
    };
    li.onmouseleave = () => hidePreview();
    li.onclick = () => pickSuggest(+li.dataset.i);
  });
  if (suggestHi >= 0) showPreview(suggestItems[suggestHi]);
}
async function runSuggest(q, pickFirst = false) {
  q = String(q || "").trim();
  if (q.length < 3) { clearSuggest(); return; }
  const seq = ++suggestSeq;
  try {
    const res = await geocoder.search(q);
    if (seq !== suggestSeq) return;
    suggestItems = res;
    suggestHi = res.length ? 0 : -1;
    renderSuggest();
    if (pickFirst && res[0]) pickSuggest(0);
  } catch (e) {
    if (isAbortError(e) || seq !== suggestSeq) return;
    status(e.message, "err");
  }
}
function scheduleSuggest() {
  clearTimeout(suggestTimer);
  const q = $("#search").value.trim();
  if (q.length < 3) { clearSuggest(); return; }
  suggestTimer = setTimeout(() => runSuggest(q), 400);
}
function pickSuggest(i) {
  const r = suggestItems[i];
  if (!r) return;
  addStop({ lat: r.lat, lon: r.lon }, r.name);
  $("#search").value = "";
  clearSuggest();
  map.panTo([r.lat, r.lon]);
}
$("#search").addEventListener("input", scheduleSuggest);
$("#search").addEventListener("keydown", e => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    if (!suggestItems.length) return;
    e.preventDefault();
    const n = suggestItems.length;
    suggestHi = e.key === "ArrowDown" ? (suggestHi + 1) % n : (suggestHi - 1 + n) % n;
    renderSuggest();
  } else if (e.key === "Enter") {
    e.preventDefault();
    if (suggestHi >= 0) pickSuggest(suggestHi);
    else runSuggest($("#search").value, true);
  } else if (e.key === "Escape") clearSuggest();
});
document.addEventListener("click", e => {
  if (!$(".search-wrap").contains(e.target)) clearSuggest();
  if ($("#menuWrap") && !$("#menuWrap").contains(e.target)) { $("#menu").hidden = true; $("#menuBtn").setAttribute("aria-expanded", "false"); }
});

// ---------- sidebar ----------
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function formatRange(start, end) {
  const p = s => { const [y, m, d] = s.split("-").map(Number); return { y, m, d, mon: MONTHS[m - 1] || "" }; };
  if (start && !end) { const a = p(start); return a.mon + " " + a.d + ", " + a.y; }
  if (!start && end) { const b = p(end); return b.mon + " " + b.d + ", " + b.y; }
  if (!start && !end) return "";
  const a = p(start), b = p(end);
  if (a.y === b.y && a.m === b.m) return a.mon + " " + a.d + " – " + b.d;
  if (a.y === b.y) return a.mon + " " + a.d + " – " + b.mon + " " + b.d;
  return a.mon + " " + a.d + ", " + a.y + " – " + b.mon + " " + b.d + ", " + b.y;
}
const fmtKm = m => m == null ? "–" : Math.round(m / 1000).toLocaleString("en-US") + " km";
const fmtH = s => s == null ? "" : Math.floor(s / 3600) + "h " + String(Math.round(s % 3600 / 60)).padStart(2, "0") + "m";
function renderSidebar() {
  const trip = active();
  $("#title").value = trip.title;
  const tl = $("#tripList"); tl.innerHTML = "";
  collection.trips.forEach(t => {
    const li = document.createElement("li");
    li.className = "trip-row" + (t.id === trip.id ? " on" : "");
    li.dataset.id = t.id;
    const range = formatRange(t.dates?.start, t.dates?.end);
    li.innerHTML = '<button type="button" class="swatch" style="background:' + t.color + '" title="Change colour"></button>' +
      '<div class="pill-text"><div class="pill-name">' + esc(t.title) + '</div>' +
      '<button type="button" class="date-label">' + esc(range || "Add dates") + "</button>" +
      '<div class="dates"><input type="date" class="ds" value="' + esc(t.dates?.start || "") + '" aria-label="Start date">' +
      '<input type="date" class="de" value="' + esc(t.dates?.end || "") + '" aria-label="End date"></div></div>' +
      '<button type="button" class="del" title="Delete trip">×</button>';
    li.querySelector(".swatch").onclick = e => { e.stopPropagation(); cycleColor(t); };
    li.querySelector(".date-label").onclick = e => { e.stopPropagation(); li.classList.add("editing"); };
    li.querySelector(".dates").onclick = e => e.stopPropagation();
    li.querySelector(".ds").onchange = e => setDate(t, "start", e.target.value);
    li.querySelector(".de").onchange = e => setDate(t, "end", e.target.value);
    li.querySelector(".del").onclick = e => { e.stopPropagation(); deleteTrip(t.id); };
    li.onmouseenter = () => { if (collection.view === "all" && t.id !== active().id) { hoverTripId = t.id; applyPathStyles(); } };
    li.onmouseleave = () => { if (hoverTripId === t.id) { hoverTripId = null; applyPathStyles(); } };
    li.onclick = () => { if (t.id !== active().id) setActive(t.id, collection.view === "all"); };
    tl.appendChild(li);
  });
  $("#viewAll").classList.toggle("on", collection.view === "all");
  $("#viewAll").textContent = collection.view === "all" ? "Showing all" : "Show all";
  const viaBtn = $("#viaToggle");
  if (viaBtn) { viaBtn.classList.toggle("on", showVias); viaBtn.textContent = showVias ? "Route points" : "Route points hidden"; }

  const ul = $("#stops"); ul.innerHTML = "";
  const cached = legCache.get(trip.id) || [];
  trip.stops.forEach((s, i) => {
    const li = document.createElement("li"); li.className = "stop-block" + (hotStopId === s.id ? " hot" : ""); li.dataset.id = s.id;
    li.innerHTML = '<div class="stop-card" style="--c:' + trip.color + '"><span class="drag" title="Drag to reorder"><i></i><i></i><i></i><i></i><i></i><i></i></span><span class="n">' + (i + 1) + '</span><input value="' + esc(s.name) + '" aria-label="Stop name"><button type="button" class="x" title="Remove" data-a="del">×</button></div>';
    const card = li.querySelector(".stop-card");
    card.onmouseenter = () => setHot(s.id, false);
    card.onmouseleave = () => { if (hotStopId === s.id) setHot(null, false); };
    li.querySelector("input").onclick = e => e.stopPropagation();
    li.querySelector("input").onchange = e => { s.name = e.target.value; changed(false); };
    li.querySelector("[data-a=del]").onclick = e => { e.stopPropagation(); trip.stops.splice(i, 1); changed(true); };
    if (i < trip.legs.length) {
      const leg = trip.legs[i], rl = cached[i];
      const lg = document.createElement("div"); lg.className = "leg" + (shimmer ? " shimmer" : "");
      const pills = showVias ? leg.via.map((v, vi) => '<div class="via-pill"><span>↳ ' + (v.name ? "via " + esc(v.name) : "Route point") + '</span><button type="button" data-vi="' + vi + '" title="Remove route point">×</button></div>').join("") : "";
      lg.innerHTML = '<div class="leg-rail"></div><div class="leg-stats">' + fmtKm(leg.distance_m) + " · " + fmtH(leg.duration_s) + (rl && rl.failed ? ' <span class="err">not routed</span>' : "") + "</div>" + pills;
      lg.onmouseenter = () => { hotLegIndex = i; applyPathStyles(); };
      lg.onmouseleave = () => { if (hotLegIndex === i) { hotLegIndex = null; applyPathStyles(); } };
      lg.querySelectorAll("[data-vi]").forEach(b => b.onclick = e => { e.stopPropagation(); leg.via.splice(+b.dataset.vi, 1); changed(true); });
      li.appendChild(lg);
    }
    ul.appendChild(li);
  });
  mountSortable();
  const tot = trip.legs.reduce((a, l) => a + (l.distance_m || 0), 0), dur = trip.legs.reduce((a, l) => a + (l.duration_s || 0), 0);
  const n = trip.stops.length;
  $("#totals").textContent = n ? fmtKm(tot) + " · " + (fmtH(dur) || "–") + " · " + n + (n === 1 ? " stop" : " stops") : "No stops yet";
  $("#coMaster").checked = trip.callouts.enabled !== false;
  const cl = $("#coList"); cl.innerHTML = "";
  trip.callouts.items.forEach((it, i) => {
    const li = document.createElement("li");
    li.innerHTML = '<label><input type="checkbox" ' + (it.visible !== false ? "checked" : "") + ' data-co="' + esc(it.id) + '"> ' + esc(it.title) + "</label>" +
      (it.image?.url ? '<img src="' + esc(it.image.url) + '" referrerpolicy="no-referrer" alt="">' : "") +
      '<button type="button" title="Zoom to" data-z>Go</button><button type="button" title="Delete callout" data-d>✕</button>';
    li.querySelector("input").onchange = e => { it.visible = e.target.checked; changed(false); hooks.emit("callouts:changed", trip.callouts); };
    li.querySelector("[data-z]").onclick = () => map.flyTo([it.lat, it.lon], Math.max(map.getZoom(), 9));
    li.querySelector("[data-d]").onclick = () => { if (confirm("Delete callout '" + it.title + "'?")) { trip.callouts.items.splice(i, 1); changed(false); } };
    cl.appendChild(li);
  });
  cl.classList.toggle("disabled", trip.callouts.enabled === false);
  const prov = calloutProviders.list();
  $("#coProviders").innerHTML = prov.map(p => '<button type="button" data-p="' + esc(p.id) + '">' + esc(p.label || p.id) + "</button>").join("");
  $("#coProviders").querySelectorAll("button").forEach(b => b.onclick = () => runProvider(b.dataset.p));
}
function mountSortable() {
  sorter?.destroy();
  sorter = null;
  if (!window.Sortable || !$("#stops")) return;
  sorter = window.Sortable.create($("#stops"), {
    handle: ".drag",
    animation: 180,
    forceFallback: true,
    fallbackOnBody: true,
    fallbackTolerance: 3,
    draggable: ".stop-block",
    dataIdAttr: "data-id",
    onEnd(evt) {
      if (evt.oldIndex == null || evt.oldIndex === evt.newIndex) return;
      const from = evt.oldIndex, to = evt.newIndex;
      setTimeout(() => {
        const t = active();
        const [moved] = t.stops.splice(from, 1);
        t.stops.splice(to, 0, moved);
        changed(true);
      }, 0);
    }
  });
}
$("#title").onchange = e => { active().title = e.target.value; changed(false); };
$("#coMaster").onchange = e => { active().callouts.enabled = e.target.checked; changed(false); hooks.emit("callouts:changed", active().callouts); };
$("#addTrip").onclick = () => addTrip();
$("#viewAll").onclick = () => setView(collection.view === "all" ? "focus" : "all");
$("#viaToggle").onclick = () => { showVias = !showVias; renderSidebar(); };
$("#menuBtn").onclick = e => {
  e.stopPropagation();
  $("#menu").hidden = !$("#menu").hidden;
  $("#menuBtn").setAttribute("aria-expanded", $("#menu").hidden ? "false" : "true");
};
$("#menu").querySelectorAll("button").forEach(b => b.addEventListener("click", () => { $("#menu").hidden = true; $("#menuBtn").setAttribute("aria-expanded", "false"); }));
document.addEventListener("keydown", e => {
  if (e.target.closest("input, textarea")) return;
  if (e.key === "1") setMode("stop");
  else if (e.key === "2") setMode("via");
  else if (e.key === "Escape") { setMode("none"); $("#menu").hidden = true; }
});
const ring = $("#cursorRing");
const mapEl = map.getContainer();
mapEl.addEventListener("mousemove", e => { ring.style.left = e.clientX + "px"; ring.style.top = e.clientY + "px"; document.body.classList.add("onmap"); });
mapEl.addEventListener("mouseleave", () => document.body.classList.remove("onmap"));

// ---------- callout add form ----------
$("#coAdd").onclick = async () => {
  const f = k => $("#cof-" + k).value.trim();
  if (!f("title")) { status("Callout needs a title", "err"); return; }
  pendingCallout = { title: f("title"), caption: f("caption") || undefined, source: "manual",
    image: f("url") ? { url: f("url"), credit: f("credit") || undefined, license: f("license") || undefined, source_url: f("src") || undefined } : undefined };
  const place = f("place");
  if (place) {
    try { const r = (await geocoder.search(place))[0]; if (!r) throw new Error("Place not found"); pendingCallout.lat = r.lat; pendingCallout.lon = r.lon; finishCallout(); }
    catch (e) { if (!isAbortError(e)) status(e.message, "err"); }
  } else { setMode("callout"); status("Click the map where the callout should point", "busy"); }
};
function finishCallout() {
  try {
    const t = active();
    const it = normalizeCallout(pendingCallout, t.callouts.items.length);
    t.callouts.items.push(it); pendingCallout = null;
    document.querySelectorAll("#coForm input").forEach(i => i.value = "");
    setMode("none"); status("Callout added"); changed(false); hooks.emit("callouts:changed", t.callouts);
  } catch (e) { status(e.message, "err"); }
}
async function runProvider(id) {
  const p = calloutProviders.get(id); if (!p) return;
  const t = active();
  status("Asking " + (p.label || id) + "…", "busy");
  try {
    const all = routeLegs.flatMap(l => l ? l.coords : []);
    const items = await p.suggest({ trip: t, routeCoords: all, max: 6 });
    const have = new Set(t.callouts.items.map(x => x.title.toLowerCase()));
    let added = 0;
    for (const raw of items) { if (t.callouts.items.length >= 12) break; const it = normalizeCallout({ source: "auto:" + id, ...raw }); if (have.has(it.title.toLowerCase())) continue; t.callouts.items.push(it); added++; }
    status(added + " callout(s) suggested"); changed(false);
  } catch (e) { status(e.message, "err"); }
}

// ---------- import / export ----------
function loadCollection(input, label = "trips") {
  try {
    collection = normalizeCollection(input);
    legCache.clear();
    routeLegs = [];
    setBasemap(collection.map.basemap, false);
    status("Loaded " + label);
    changed(false);
    routeMany(collection.trips).then(fit);
    hooks.emit("trip:loaded", active());
    return true;
  } catch (e) { status("Import failed: " + e.message, "err"); return false; }
}
function fit() {
  const pts = [];
  for (const t of visibleTrips()) {
    for (const l of legCache.get(t.id) || []) if (l) l.coords.forEach(([lo, la]) => pts.push([la, lo]));
    t.stops.forEach(s => pts.push([s.lat, s.lon]));
  }
  if (pts.length) map.fitBounds(L.latLngBounds(pts), { padding: [48, 48] });
}
function downloadName() {
  const base = collection.trips.length > 1 ? "road-trips" : (active().title || "trip");
  return base.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") + ".roadtrip.json";
}
$("#exportBtn").onclick = () => {
  const blob = new Blob([serializeCollection(collection)], { type: "application/json" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
  a.download = downloadName();
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  status("Exported");
};
$("#copyBtn").onclick = async () => { try { await navigator.clipboard.writeText(serializeCollection(collection)); status("JSON copied"); } catch { status("Clipboard blocked; use Export", "err"); } };
$("#importBtn").onclick = () => $("#file").click();
$("#file").onchange = async e => { const f = e.target.files[0]; if (f) loadCollection(await f.text(), f.name); e.target.value = ""; };
$("#pasteBtn").onclick = () => { const t = prompt("Paste trip JSON"); if (t) loadCollection(t, "pasted JSON"); };
async function loadExample() {
  const r = await fetch("examples/hyd-mumbai-goa.json");
  if (!r.ok) throw new Error("example " + r.status);
  return loadCollection(await r.text(), "example");
}
$("#exampleBtn").onclick = () => loadExample().catch(e => status(e.message, "err"));
$("#newBtn").onclick = () => { if (confirm("Start a new empty collection? This clears every trip.")) loadCollection(emptyCollection(), "new collection"); };
$("#rerouteBtn").onclick = () => { active().legs.forEach(l => delete l.geometry); routeAll(); };
document.addEventListener("dragover", e => e.preventDefault());
document.addEventListener("drop", async e => { e.preventDefault(); const f = e.dataTransfer.files?.[0]; if (f) loadCollection(await f.text(), f.name); });

// ---------- public API for agents / later layers ----------
function tripSnapshot(t) {
  const copy = JSON.parse(JSON.stringify(t));
  copy.map = { ...collection.map };
  copy.format = FORMAT;
  return copy;
}
const plugins = createPluginRegistry(() => ({
  map, L, hooks,
  getTrip: () => active(),
  getCollection: () => collection,
  setTrip: t => loadCollection(t, "plugin"),
  getRouteLegs: () => routeLegs,
  routers, basemaps, callouts: calloutProviders, planShots
}));
window.RoadTrip = {
  version: 2, hooks, map, routers, basemaps, calloutProviders, planShots,
  registerPlugin: p => plugins.register(p),
  getTrip: () => tripSnapshot(active()),
  getCollection: () => JSON.parse(serializeCollection(collection)),
  getRouteLegs: () => routeLegs,
  loadTrip: t => loadCollection(t, "API"),
  loadCollection: t => loadCollection(t, "API"),
  addTrip, setActiveTrip: id => setActive(id, false), setView,
  setBasemap: id => setBasemap(id),
  setCalloutsEnabled: on => { active().callouts.enabled = !!on; changed(false); },
  setCalloutVisible: (id, on) => { const it = active().callouts.items.find(x => x.id === id); if (it) { it.visible = !!on; changed(false); } },
  addVia: (lat, lon, legIndex) => addVia({ lat, lng: lon }, legIndex),
  routeAll, fit,
  calloutCount: () => callouts.count(),
};

// ---------- boot ----------
setMode("stop");
setBasemap(collection.map.basemap, false);
renderSidebar();
const params = new URLSearchParams(location.search);
(async () => {
  try {
    const src = params.get("trip");
    if (src) {
      try { const r = await fetch(src); if (!r.ok) throw new Error(r.status); loadCollection(await r.text(), src); }
      catch (e) { status("Could not load " + src + ": " + e.message, "err"); }
    } else if (params.has("example")) await loadExample();
    else {
      const last = localStorage.getItem(STORE) || localStorage.getItem(OLD_STORE);
      if (!last || !loadCollection(last, "last session")) renderSidebar();
    }
  } finally {
    window.dispatchEvent(new Event("roadtrip:ready"));
  }
})();
