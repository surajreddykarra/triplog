# Road Trip Map (layer 1 MVP)

Live: [https://surajreddykarra.github.io/triplog/](https://surajreddykarra.github.io/triplog/)
Example: [https://surajreddykarra.github.io/triplog/?example](https://surajreddykarra.github.io/triplog/?example)

Static web app for a collection of road trips: search a place and it drops in as a stop, drag stops to reorder, bend legs with route points, add photo callouts, and export or import the whole collection. Show every trip at once (each in its own colour) or focus one. A refresh keeps the collection in localStorage. An old single-trip JSON file still imports.
No build step; plain ES modules + Leaflet and SortableJS from `vendor/`. Serve the folder with any static server (`python3 -m http.server`).

- Format: [SCHEMA.md](SCHEMA.md) · Example (two trips): [examples/hyd-mumbai-goa.json](examples/hyd-mumbai-goa.json)
- URL params: `?example` loads the example, `?trip=<url>` loads a JSON file from a URL (CORS must allow it). A single-trip file is wrapped into a collection.

## Modules (swap any of them)
| file | role | interface |
|---|---|---|
| `js/core/trip-format.js` | collection + trip JSON: normalize/validate, legs, polyline codec | pure, Node-safe. `normalizeCollection` accepts a v2 collection or a v1 single trip |
| `js/routing/osrm.js`, `js/routing/index.js` | routing providers (OSRM demo, straight-line) | `route([{lat,lon}...]) -> {coords:[[lon,lat]], distance_m, duration_s}`; `routers.register(id, factory)` |
| `js/geocode/photon.js`, `js/geocode/nominatim.js`, `js/geocode/index.js` | suggestions (Photon, India-biased) and reverse (Nominatim, ≤1 req/s) | `search(q)`, `reverse(lat,lon)` on `geocoder` |
| `js/map/basemaps.js` | basemap registry (dark, light, topo, opentopo, satellite, osm) | `basemaps.register({id,label,layers})` |
| `js/map/labels.js` | which stop names to draw as you zoom | `labeledStopIndexes(count, zoom)`, `labelFontPx(zoom)` |
| `js/callouts/layer.js` | photo callout rendering (Vox-style polaroids) | `render(trip.callouts)` |
| `js/callouts/providers.js` | **hook for auto landmark detection (none shipped in v1)** | `calloutProviders.register({id,label,suggest({trip,routeCoords,max}) -> Callout[]})` → a "Suggest" button appears |
| `js/camera/shots.js` | camera shot planner for layer 2/3 (Kia-style per-leg zoom in/out + outro) | `planShots(legs) -> [{kind,bounds,move_ms,hold_ms}]` |
| `js/core/hooks.js` | event bus + plugin registry | events `trip:loaded`, `trip:changed`, `trip:activated`, `collection:changed`, `route:updated`, `basemap:changed`, `callouts:changed` |

Everything is exposed on `window.RoadTrip` (`loadTrip`, `loadCollection`, `getTrip`, `getCollection`, `addTrip`, `setActiveTrip`, `setView`, `getRouteLegs`, `registerPlugin`, `hooks`, `setBasemap`, `setCalloutsEnabled`, `setCalloutVisible`, `addVia`, `planShots`). `getTrip()` is the trip currently being edited. `loadTrip` accepts either a collection or a legacy single trip.

Plugin example (layer 2 animation would look like this):
```js
RoadTrip.registerPlugin({ id: "flythrough", setup({ map, hooks, getRouteLegs, planShots }) {
  hooks.on("route:updated", ({ legs }) => console.log(planShots(legs)));
}});
```

## Test
`cd tests && npm i && node smoke.mjs` (headless Chrome via puppeteer-core; serves the folder on :8765).

## Credits / limits
OSRM public demo server (fair use, may rate-limit). Place suggestions use the public Photon server (debounced, India-biased). Reverse geocoding uses Nominatim at 1 request/second. Esri / OpenTopoMap / OSM tiles with attribution shown on the map. Photos from Wikimedia Commons with their licenses. Stop reordering uses SortableJS (MIT).
