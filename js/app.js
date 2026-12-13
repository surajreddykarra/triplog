import { emptyCollection, normalizeCollection, normalizeCallout, buildLegs, legKey, serializeCollection, encodePolyline, decodePolyline, simplify, newId, PALETTE, FORMAT } from "./core/trip-format.js";
import { createHooks, createPluginRegistry } from "./core/hooks.js";
import { routers } from "./routing/index.js";
import { geocoder, isAbortError } from "./geocode/index.js";
import { basemaps } from "./map/basemaps.js";
import { labelFontPx, labeledStopIndexes } from "./map/labels.js";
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

const map = L.map("map", { zoomControl: true, worldCopyJump: true, preferCanvas: false }).setView([18.5, 76.5], 6);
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
  const trips = visibleTrips();
  const ordered = trips.filter(t => t.id !== active().id).concat([active()].filter(t => trips.includes(t)));
  const casing = lightBase() ? "#ffffff" : "#000000";
  for (const t of ordered) {
    const legs = legCache.get(t.id) || [];
    const mine = t.id === active().id;
    legs.forEach((leg, i) => {
      if (!leg) return;
      const ll = leg.coords.map(([lon, lat]) => [lat, lon]);
      L.polyline(ll, { color: casing, weight: mine ? 10 : 8, opacity: lightBase() ? 0.9 : 0.5, interactive: false }).addTo(routeGroup);
      const line = L.polyline(ll, { color: t.color, weight: mine ? 5 : 3.5, opacity: mine ? 1 : 0.9, dashArray: leg.failed ? "6 6" : null, className: "route-line" + (leg.failed ? " failed" : "") });
      if (mine) line.on("click", ev => { if (clickMode === "via") { L.DomEvent.stop(ev); addVia(ev.latlng, i); } });
      line.addTo(routeGroup);
    });
  }
  drawMarkers();
}
function drawMarkers() {
  markerGroup.clearLayers();
  const zoom = map.getZoom();
  const px = labelFontPx(zoom);
  for (const t of visibleTrips()) {
    const mine = t.id === active().id;
    const labeled = new Set(labeledStopIndexes(t.stops.length, zoom));
    t.stops.forEach((s, i) => {
      const show = labeled.has(i);
      const kind = i === 0 ? "start" : i === t.stops.length - 1 ? "end" : "mid";
      const html = '<div class="stop stop-' + kind + (show ? "" : " nolabel") + '" style="--c:' + t.color + ";--fs:" + px + 'px"><span>' + (i + 1) + "</span>" + (show ? "<b>" + esc(s.name) + "</b>" : "") + "</div>";
      const marker = L.marker([s.lat, s.lon], { icon: L.divIcon({ className: "stop-icon", html, iconSize: [0, 0] }), draggable: mine, title: s.name, zIndexOffset: mine ? 400 : 0 });
      if (mine) marker.on("dragend", e => { const p = e.target.getLatLng(); s.lat = +p.lat.toFixed(6); s.lon = +p.lng.toFixed(6); changed(true); });
      else marker.on("click", () => setActive(t.id, true));
      marker.addTo(markerGroup);
    });
    t.legs.forEach(leg => leg.via.forEach((v, vi) => {
      const marker = L.marker([v.lat, v.lon], {
        icon: L.divIcon({ className: "via-icon", html: '<div class="via"></div>', iconSize: [8, 8], iconAnchor: [4, 4] }),
        draggable: mine, interactive: mine, keyboard: false, title: mine ? "Route point" : ""
      });
      if (mine) {
        marker.on("dragend", e => { const p = e.target.getLatLng(); v.lat = +p.lat.toFixed(6); v.lon = +p.lng.toFixed(6); changed(true); });
        marker.on("click", () => { if (confirm("Remove this route point?")) { leg.via.splice(vi, 1); changed(true); } });
      }
      marker.addTo(markerGroup);
    }));
  }
}
map.on("zoomend", drawMarkers);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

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
  if (reroute) { rebuildLegs(t); legCache.delete(t.id); if (t.id === active().id) routeLegs = []; }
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
  document.querySelectorAll("[data-mode]").forEach(b => b.classList.toggle("on", b.dataset.mode === m));
  map.getContainer().style.cursor = m === "none" ? "" : "crosshair";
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
function clearSuggest() {
  suggestSeq++;
  suggestItems = []; suggestHi = -1;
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
    li.onmouseenter = () => { suggestHi = +li.dataset.i; ul.querySelectorAll("li").forEach(n => { n.classList.toggle("on", n === li); n.setAttribute("aria-selected", n === li ? "true" : "false"); }); };
    li.onclick = () => pickSuggest(+li.dataset.i);
  });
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
$("#searchBtn").onclick = () => { if (suggestHi >= 0) pickSuggest(suggestHi); else runSuggest($("#search").value, true); };
document.addEventListener("click", e => { if (!$(".search-wrap").contains(e.target)) clearSuggest(); });

// ---------- sidebar ----------
const fmtKm = m => m == null ? "–" : (m / 1000).toFixed(0) + " km";
const fmtH = s => s == null ? "" : Math.floor(s / 3600) + "h " + String(Math.round(s % 3600 / 60)).padStart(2, "0") + "m";
function renderSidebar() {
  const trip = active();
  $("#title").value = trip.title;
  const tl = $("#tripList"); tl.innerHTML = "";
  collection.trips.forEach(t => {
    const li = document.createElement("li");
    li.className = "trip-row" + (t.id === trip.id ? " on" : "");
    li.dataset.id = t.id;
    li.innerHTML = '<button type="button" class="swatch" style="background:' + t.color + '" title="Change colour"></button>' +
      '<input class="trip-name" value="' + esc(t.title) + '" aria-label="Trip name">' +
      '<button type="button" class="del" title="Delete trip">✕</button>' +
      '<div class="dates"><input type="date" class="ds" value="' + esc(t.dates?.start || "") + '" aria-label="Start date">' +
      '<input type="date" class="de" value="' + esc(t.dates?.end || "") + '" aria-label="End date"></div>';
    li.querySelector(".swatch").onclick = e => { e.stopPropagation(); cycleColor(t); };
    const name = li.querySelector(".trip-name");
    name.onclick = e => e.stopPropagation();
    name.onchange = e => { t.title = e.target.value; if (t.id === active().id) $("#title").value = t.title; persist(); hooks.emit("trip:changed", active()); };
    li.querySelector(".del").onclick = e => { e.stopPropagation(); deleteTrip(t.id); };
    li.querySelector(".ds").onchange = e => setDate(t, "start", e.target.value);
    li.querySelector(".de").onchange = e => setDate(t, "end", e.target.value);
    li.querySelector(".dates").onclick = e => e.stopPropagation();
    li.onclick = () => { if (t.id !== active().id) setActive(t.id, collection.view === "all"); };
    tl.appendChild(li);
  });
  $("#viewAll").classList.toggle("on", collection.view === "all");
  $("#viewAll").textContent = collection.view === "all" ? "Showing all" : "Show all";

  const ul = $("#stops"); ul.innerHTML = "";
  const cached = legCache.get(trip.id) || [];
  trip.stops.forEach((s, i) => {
    const li = document.createElement("li"); li.className = "stop-block"; li.dataset.id = s.id;
    li.innerHTML = '<div class="stop-row"><span class="drag" title="Drag to reorder">⋮⋮</span><span class="n" style="background:' + trip.color + '">' + (i + 1) + '</span><input value="' + esc(s.name) + '" aria-label="Stop name"><button type="button" title="Remove" data-a="del">✕</button></div>';
    li.querySelector("input").onchange = e => { s.name = e.target.value; changed(false); };
    li.querySelector("[data-a=del]").onclick = () => { trip.stops.splice(i, 1); changed(true); };
    if (i < trip.legs.length) {
      const leg = trip.legs[i], rl = cached[i];
      const lg = document.createElement("div"); lg.className = "leg-row";
      lg.innerHTML = "<span>" + fmtKm(leg.distance_m) + " · " + fmtH(leg.duration_s) + "</span>" +
        (leg.via.length ? '<span class="via-count">' + leg.via.length + " route pt" + (leg.via.length > 1 ? "s" : "") + " <button type=\"button\" data-clear>clear</button></span>" : "") +
        (rl && rl.failed ? '<span class="err">not routed</span>' : "");
      const c = lg.querySelector("[data-clear]"); if (c) c.onclick = () => { leg.via = []; changed(true); };
      li.appendChild(lg);
    }
    ul.appendChild(li);
  });
  mountSortable();
  const tot = trip.legs.reduce((a, l) => a + (l.distance_m || 0), 0), dur = trip.legs.reduce((a, l) => a + (l.duration_s || 0), 0);
  $("#totals").textContent = trip.legs.length ? "Total " + fmtKm(tot) + " · " + fmtH(dur) + " driving" : "Add stops by searching or clicking the map.";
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
    animation: 150,
    forceFallback: true,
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
