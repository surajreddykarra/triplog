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
  await page.click("#search", { clickCount: 3 }); await page.type("#search", q); await page.keyboard.press("Enter");
  await page.waitForSelector("#results li[data-i]", { timeout: 20000 });
  await page.click("#results li[data-i='0']");
  await new Promise(r => setTimeout(r, 1500));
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

// 3. export via button (download) and re-import via file input
const client = await page.createCDPSession();
await client.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: OUT });
for (const f of fs.readdirSync(OUT)) if (f.endsWith(".json")) fs.unlinkSync(OUT + f);
await page.click("#exportBtn");
await new Promise(r => setTimeout(r, 2000));
const dl = fs.readdirSync(OUT).find(f => f.endsWith(".roadtrip.json"));
check(!!dl, "export downloaded " + dl);
const exported = JSON.parse(fs.readFileSync(OUT + dl, "utf8"));
await page.evaluate(() => RoadTrip.loadTrip({ format: "roadtrip-map", stops: [] }));
const input = await page.$("#file"); await input.uploadFile(OUT + dl);
await waitStatus(/Route ready|could not/);
const re = await page.evaluate(() => RoadTrip.getTrip());
check(JSON.stringify(re.stops) === JSON.stringify(exported.stops) && JSON.stringify(re.legs.map(l => l.via)) === JSON.stringify(exported.legs.map(l => l.via)), "re-import matches export (stops + route points)");
check(re.legs.every(l => l.geometry && l.geometry.polyline), "re-imported route uses cached geometry");

// 4. example with callouts, basemaps, toggles
await page.goto(BASE + "?example", { waitUntil: "networkidle2" });
await waitStatus(/Route ready|could not/);
await page.evaluate(() => RoadTrip.fit());
await new Promise(r => setTimeout(r, 3000));
let n = await page.evaluate(() => RoadTrip.calloutCount());
const imgsOk = await page.evaluate(() => [...document.querySelectorAll(".co-card img")].map(i => i.complete && i.naturalWidth > 0));
check(n === 2, "example shows " + n + " callouts; images loaded: " + JSON.stringify(imgsOk));
await page.screenshot({ path: OUT + "example-dark-callouts.png" });
await page.click("#coMaster"); n = await page.evaluate(() => RoadTrip.calloutCount());
check(n === 0 && (await page.evaluate(() => RoadTrip.getTrip().callouts.enabled)) === false, "master toggle off hides all + saved in JSON");
await page.click("#coMaster");
await page.click("#coList input[data-co=western-ghats]"); n = await page.evaluate(() => RoadTrip.calloutCount());
const vis = await page.evaluate(() => RoadTrip.getTrip().callouts.items.map(i => i.id + ":" + i.visible));
check(n === 1, "per-callout toggle hides Western Ghats only: " + vis.join(", "));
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
console.log("page errors:", errs.filter(e => !/favicon/.test(e)));
await browser.close();
console.log(fails.length ? "FAILURES: " + fails.length : "ALL PASS");
