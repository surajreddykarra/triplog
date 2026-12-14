import puppeteer from "puppeteer-core";
import fs from "node:fs";
const BASE = process.env.BASE || "http://127.0.0.1:8765/";
const OUT = new URL("./out-artifacts/", import.meta.url).pathname; fs.mkdirSync(OUT, { recursive: true });
const log = (...a) => console.log("•", ...a);
const fails = []; const check = (c, m) => { console.log(c ? "  PASS" : "  FAIL", m); if (!c) fails.push(m); };
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--window-size=1440,900"] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
const errs = []; page.on("pageerror", e => errs.push(e.message)); page.on("console", m => { if (m.type() === "error") errs.push(m.text()); });
const waitStatus = async (re, t = 60000) => page.waitForFunction(r => new RegExp(r).test(document.querySelector("#status").textContent), { timeout: t }, re.source);
const tilesFrom = () => page.evaluate(() => [...document.querySelectorAll(".leaflet-tile-pane img")].filter(i => i.complete && i.naturalWidth > 0).map(i => new URL(i.src).host + new URL(i.src).pathname.split("/").slice(0, 6).join("/")));

// 1. build Hyderabad -> Mumbai -> Goa from scratch via search UI
await page.goto(BASE, { waitUntil: "networkidle2" });
await page.evaluate(() => localStorage.clear());
await page.goto(BASE, { waitUntil: "networkidle2" });
for (const q of ["Hyderabad, Telangana", "Mumbai", "Panaji"]) {
  const before = await page.evaluate(() => RoadTrip.getTrip().stops.length);
  await page.evaluate(() => document.querySelector("#search").scrollIntoView({ block: "center" }));
  await page.click("#search", { clickCount: 3 });
  await page.type("#search", q, { delay: 20 });
  await page.waitForSelector("#results li[data-i='0']", { timeout: 20000 });
  await page.click("#results li[data-i='0']");
  await page.waitForFunction(n => RoadTrip.getTrip().stops.length > n, { timeout: 20000 }, before);
}
await waitStatus(/Route ready|could not/);
let t = await page.evaluate(() => RoadTrip.getTrip());
check(t.stops.length === 3 && t.legs.length === 2, "3 stops / 2 legs built via search: " + t.stops.map(s => s.name).join(" -> "));
check(t.legs.every(l => l.distance_m > 100000), "both legs routed by OSRM: " + t.legs.map(l => Math.round(l.distance_m / 1000) + "km").join(", "));

// 2. add a route point by clicking the map in "Route point" mode (Kolhapur, on the Mumbai->Goa leg)
await page.evaluate(() => RoadTrip.map.setView([16.705, 74.2433], 8));
await page.click("[data-mode=via]");
const pt = await page.evaluate(() => { const p = RoadTrip.map.latLngToContainerPoint([16.705, 74.2433]); const r = RoadTrip.map.getContainer().getBoundingClientRect(); return { x: r.left + p.x, y: r.top + p.y }; });
await page.mouse.click(pt.x, pt.y);
await waitStatus(/Route ready|could not/);
t = await page.evaluate(() => RoadTrip.getTrip());
check(t.legs[1].via.length === 1, "route point added to leg 2 at " + JSON.stringify(t.legs[1].via[0]) + ", leg 2 now " + Math.round(t.legs[1].distance_m / 1000) + "km");
await page.evaluate(() => RoadTrip.map.setZoom(12));
await new Promise(r => setTimeout(r, 300));
const labeled = await page.evaluate(() => {
  const vias = [...document.querySelectorAll(".leaflet-marker-pane .via")];
  const labels = [...document.querySelectorAll(".leaflet-marker-pane .stop b")].filter(b => !b.classList.contains("off")).map(b => b.textContent);
  return { vias: vias.length, viaText: vias.some(v => (v.textContent || "").trim().length > 0), labels: labels.length };
});
check(labeled.vias >= 1 && !labeled.viaText && labeled.labels >= 3, "stop names are labeled (" + labeled.labels + "), route point is a dot without text");

// 3. export via button (download) and re-import via file input
const client = await page.createCDPSession();
await client.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: OUT });
for (const f of fs.readdirSync(OUT)) if (f.endsWith(".json")) fs.unlinkSync(OUT + f);
await page.click("#menuBtn");
await page.click("#exportBtn");
await new Promise(r => setTimeout(r, 2000));
const dl = fs.readdirSync(OUT).find(f => f.endsWith(".roadtrip.json"));
check(!!dl, "export downloaded " + dl);
const exported = JSON.parse(fs.readFileSync(OUT + dl, "utf8"));
check(exported.format === "roadtrip-map" && exported.version === 2 && Array.isArray(exported.trips) && exported.trips.length >= 1, "export is a collection");
const expTrip = exported.trips.find(tr => tr.id === exported.active) || exported.trips[0];
await page.evaluate(() => RoadTrip.loadTrip({ format: "roadtrip-map", stops: [] }));
const input = await page.$("#file"); await input.uploadFile(OUT + dl);
await waitStatus(/Route ready|could not/);
const re = await page.evaluate(() => RoadTrip.getTrip());
check(JSON.stringify(re.stops) === JSON.stringify(expTrip.stops) && JSON.stringify(re.legs.map(l => l.via)) === JSON.stringify(expTrip.legs.map(l => l.via)), "re-import matches export (stops + route points)");
check(re.legs.every(l => l.geometry && l.geometry.polyline), "re-imported route uses cached geometry");

// 4. example with callouts, basemaps, toggles
await page.goto(BASE + "?example", { waitUntil: "networkidle2" });
await waitStatus(/Route ready|could not/);
await page.evaluate(() => RoadTrip.fit());
await new Promise(r => setTimeout(r, 3000));
let n = await page.evaluate(() => RoadTrip.calloutCount());
const imgsOk = await page.evaluate(() => [...document.querySelectorAll(".co-card img")].map(i => i.complete && i.naturalWidth > 0));
check(n === 3, "example shows " + n + " callouts across both trips; images loaded: " + JSON.stringify(imgsOk));
await page.screenshot({ path: OUT + "example-dark-callouts.png" });
await page.click("#coMaster"); n = await page.evaluate(() => RoadTrip.calloutCount());
check(n === 1 && (await page.evaluate(() => RoadTrip.getTrip().callouts.enabled)) === false, "master toggle hides the active trip's callouts only");
await page.click("#coMaster");
await page.click("#coList input[data-co=western-ghats]"); n = await page.evaluate(() => RoadTrip.calloutCount());
const vis = await page.evaluate(() => RoadTrip.getTrip().callouts.items.map(i => i.id + ":" + i.visible));
check(n === 2, "per-callout toggle hides Western Ghats only: " + vis.join(", "));
await page.click("#coList input[data-co=western-ghats]");
for (const id of ["light", "topo", "opentopo", "satellite", "dark"]) {
  await page.select("#basemap", id);
  await new Promise(r => setTimeout(r, 3500));
  const tiles = await tilesFrom(); const saved = await page.evaluate(() => RoadTrip.getTrip().map.basemap);
  check(tiles.length > 0 && saved === id, "basemap " + id + ": " + tiles.length + " tiles loaded from " + [...new Set(tiles.map(s => s.split("/")[0] + "/" + (s.split("/")[4] || "")))].join(",") + "; saved=" + saved);
  if (id === "topo" || id === "satellite") await page.screenshot({ path: OUT + "example-" + id + ".png" });
}
// 5. manual callout add (place search)
await page.click("#coForm summary");
await page.type("#cof-title", "Kolhapur"); await page.type("#cof-place", "Kolhapur");
await page.click("#coAdd"); await waitStatus(/Callout added|not found|failed/, 20000);
check((await page.evaluate(() => RoadTrip.getTrip().callouts.items.length)) === 3, "manual callout added via place search");

// 6. second trip, autocomplete without Enter, keyboard pick, labels, drag reorder, persistence
const tripsBefore = await page.evaluate(() => RoadTrip.getCollection().trips.length);
await page.click("#addTrip");
await page.waitForFunction(n => RoadTrip.getCollection().trips.length === n + 1, {}, tripsBefore);
check((await page.evaluate(() => RoadTrip.getCollection().trips.length)) === tripsBefore + 1, "add trip appends a trip (" + (tripsBefore + 1) + ")");
await page.evaluate(() => document.querySelector("#search").scrollIntoView({ block: "center" }));
await page.click("#search", { clickCount: 3 });
await page.type("#search", "Bengaluru", { delay: 30 });
await page.waitForSelector("#results li[data-i='0']", { timeout: 20000 });
const appearedBeforeEnter = await page.evaluate(() => document.querySelectorAll("#results li[data-i]").length > 0);
check(appearedBeforeEnter, "suggestions appear before Enter");
await page.click("#results li[data-i='0']");
await page.waitForFunction(() => RoadTrip.getTrip().stops.length >= 1);
await page.click("#search", { clickCount: 3 });
await page.type("#search", "Chennai", { delay: 30 });
await page.waitForSelector("#results li[data-i='1']", { timeout: 20000 });
const beforeHi = await page.evaluate(() => document.querySelector("#results li.on")?.dataset.i);
await page.keyboard.press("ArrowDown");
const afterHi = await page.evaluate(() => {
  const li = document.querySelector("#results li.on");
  return { i: li?.dataset.i, name: li?.querySelector("b")?.textContent || "" };
});
check(beforeHi !== afterHi.i, "arrow keys move the suggestion highlight (" + beforeHi + " -> " + afterHi.i + ")");
const stopsBefore = await page.evaluate(() => RoadTrip.getTrip().stops.length);
await page.keyboard.press("Enter");
await page.waitForFunction(n => RoadTrip.getTrip().stops.length > n, { timeout: 20000 }, stopsBefore);
const added = await page.evaluate(() => RoadTrip.getTrip().stops.at(-1).name);
check(added === afterHi.name, "Enter adds the highlighted place (" + added + ")");
await waitStatus(/Route ready|could not/);
await page.click("#viewAll");
await page.waitForFunction(() => RoadTrip.getCollection().view === "all");
await waitStatus(/Route ready|could not/);
await page.evaluate(() => RoadTrip.fit());
await new Promise(r => setTimeout(r, 2500));
const colors = await page.evaluate(() => [...new Set([...document.querySelectorAll("path.route-line")].map(p => (p.getAttribute("stroke") || "").toLowerCase()))]);
check(colors.length >= 2, "both trips drawn in their own colours: " + colors.join(", "));
await page.screenshot({ path: OUT + "multi-trip.png" });

await page.evaluate(() => RoadTrip.map.setZoom(11));
await new Promise(r => setTimeout(r, 700));
const high = await page.evaluate(() => ({
  labels: [...document.querySelectorAll(".leaflet-marker-pane .stop b")].filter(b => !b.classList.contains("off")).map(b => b.textContent),
  viaText: [...document.querySelectorAll(".leaflet-marker-pane .via")].some(v => (v.textContent || "").trim().length > 0)
}));
await page.evaluate(() => RoadTrip.map.setZoom(4));
await new Promise(r => setTimeout(r, 700));
const low = await page.evaluate(() => [...document.querySelectorAll(".leaflet-marker-pane .stop b")].filter(b => !b.classList.contains("off")).map(b => b.textContent));
check(high.labels.length > low.length && low.length >= 2 && !high.viaText, "zoom 11 labels " + high.labels.length + " stops, zoom 4 labels " + low.length + ", route points have no text");

await page.evaluate(() => {
  const id = RoadTrip.getCollection().active;
  RoadTrip.setView("focus");
  RoadTrip.setActiveTrip(id);
});
await page.waitForFunction(() => document.querySelectorAll("#stops .stop-block").length >= 2);
await page.evaluate(() => document.querySelector("#stops .stop-block:last-child .drag").scrollIntoView({ block: "center" }));
const before = await page.evaluate(() => RoadTrip.getTrip().stops.map(s => s.name));
const handle = await page.$("#stops .stop-block:last-child .drag");
const first = await page.$("#stops .stop-block:first-child");
const hb = await handle.boundingBox();
const fb = await first.boundingBox();
await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
await page.mouse.down();
await page.mouse.move(fb.x + fb.width / 2, fb.y + 4, { steps: 15 });
await page.mouse.up();
try {
  await page.waitForFunction(name => RoadTrip.getTrip().stops[0].name !== name, { timeout: 8000 }, before[0]);
} catch {}
const after = await page.evaluate(() => RoadTrip.getTrip().stops.map(s => s.name));
check(after[0] !== before[0] && after.length === before.length, "drag reorder moved '" + before.join(" > ") + "' to '" + after.join(" > ") + "'");

await page.reload({ waitUntil: "networkidle2" });
await page.waitForFunction(() => window.RoadTrip && RoadTrip.getCollection().trips.length >= 2, { timeout: 20000 });
check((await page.evaluate(() => RoadTrip.getCollection().trips.length)) >= 2, "refresh keeps the collection");

const v1 = await page.evaluate(() => {
  const ok = RoadTrip.loadTrip({ format: "roadtrip-map", version: 1, title: "Legacy", stops: [{ name: "Old start", lat: 17.3, lon: 78.4 }, { name: "Old end", lat: 19, lon: 72.8 }] });
  const c = RoadTrip.getCollection();
  return !!(ok && c.version === 2 && c.trips.length === 1 && c.trips[0].title === "Legacy" && c.trips[0].stops.length === 2 && c.trips[0].stops[0].name === "Old start");
});
check(v1, "v1 single-trip JSON imports as a collection");

console.log("page errors:", errs.filter(e => !/favicon/.test(e)));
await browser.close();
console.log(fails.length ? "FAILURES: " + fails.length : "ALL PASS");
process.exit(fails.length ? 1 : 0);
