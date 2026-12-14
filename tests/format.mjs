import { normalizeCollection, serializeCollection, emptyCollection, VERSION } from "../js/core/trip-format.js";
import { labeledStopIndexes, labelFontPx, pickVisibleLabels } from "../js/map/labels.js";

const fails = [];
const check = (c, m) => { console.log(c ? "  PASS" : "  FAIL", m); if (!c) fails.push(m); };

const v1 = {
  format: "roadtrip-map", version: 1, title: "Legacy",
  stops: [{ id: "a", name: "A", lat: 17.3, lon: 78.4 }, { id: "b", name: "B", lng: 72.8, lat: 19 }],
  map: { basemap: "light" },
  callouts: { enabled: true, items: [] }
};
const col = normalizeCollection(v1);
check(col.version === VERSION && col.trips.length === 1, "v1 file becomes one trip");
check(col.trips[0].title === "Legacy" && col.trips[0].stops.length === 2 && col.trips[0].stops[1].lon === 72.8, "v1 stops kept, lng accepted");
check(col.map.basemap === "light" && col.view === "focus", "v1 basemap lifted onto the collection");
const round = normalizeCollection(serializeCollection(col));
check(round.trips[0].title === "Legacy" && round.map.basemap === "light", "collection round-trips");

const two = normalizeCollection({
  format: "roadtrip-map", version: 2, active: "b", view: "all",
  map: { basemap: "dark" },
  trips: [
    { id: "a", title: "One", color: "#e3b23c", dates: { start: "2026-01-01", end: "nope" }, stops: [{ name: "X", lat: 1, lon: 2 }] },
    { id: "b", title: "Two", dates: { start: "2019-11-02", end: "2019-11-09" }, stops: [{ name: "Y", lat: 3, lon: 4 }] }
  ]
});
check(two.active === "b" && two.view === "all" && two.trips.length === 2, "collection keeps active, view, both trips");
check(two.trips[0].dates?.start === "2026-01-01" && !two.trips[0].dates.end, "bad date dropped, good date kept");
check(two.trips[1].dates.end === "2019-11-09" && two.trips[1].color === "#10B981", "second trip dates and default colour");

let threw = false;
try { normalizeCollection({ format: "roadtrip-map", version: 9, trips: [{ stops: [] }] }); } catch { threw = true; }
check(threw, "newer collection version is rejected");
threw = false;
try { normalizeCollection({ format: "roadtrip-map", version: 2, trips: [] }); } catch { threw = true; }
check(threw, "empty trips array is rejected");

const empty = emptyCollection();
check(empty.trips.length === 1 && empty.trips[0].stops.length === 0, "empty collection has one blank trip");

check(JSON.stringify(labeledStopIndexes(10, 4)) === JSON.stringify([0, 9]), "zoom 4 labels only the ends");
check(labeledStopIndexes(10, 6).length === 4 && labeledStopIndexes(10, 6)[0] === 0, "zoom 6 labels four stops, including the start");
check(labeledStopIndexes(3, 6).length === 3, "a short trip keeps every name at zoom 6");
check(labeledStopIndexes(10, 11).length === 10 && labelFontPx(11) > labelFontPx(4), "zoomed in, every stop is labeled and the type is larger");
const hidden = pickVisibleLabels([
  { id: "a", priority: 0, x: 0, y: 0, w: 40, h: 16, force: false },
  { id: "b", priority: 2, x: 10, y: 0, w: 40, h: 16, force: false },
  { id: "c", priority: 2, x: 200, y: 0, w: 40, h: 16, force: false },
  { id: "d", priority: 5, x: 8, y: 0, w: 30, h: 16, force: true }
]);
check(hidden.has("b") && !hidden.has("a") && !hidden.has("c") && !hidden.has("d"), "collision keeps endpoints and a hovered label, hides the overlap");

console.log(fails.length ? "FAILURES: " + fails.length : "ALL PASS");
process.exit(fails.length ? 1 : 0);
