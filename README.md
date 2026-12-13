# Road Trip Map (layer 1 MVP)

Live: [https://surajreddykarra.github.io/triplog/](https://surajreddykarra.github.io/triplog/)
Example: [https://surajreddykarra.github.io/triplog/?example](https://surajreddykarra.github.io/triplog/?example)

Static web app: plan a road trip on a map, bend legs with route points, add photo callouts, export/import a trip JSON.
No build step; plain ES modules + Leaflet from CDN. Serve the folder with any static server (`python3 -m http.server`).

- Format: [SCHEMA.md](SCHEMA.md) · Example: [examples/hyd-mumbai-goa.json](examples/hyd-mumbai-goa.json)
- URL params: `?example` loads the example, `?trip=<url>` loads a JSON from a URL (CORS must allow it).

## Modules (swap any of them)
| file | role | interface |
|---|---|---|
| `js/core/trip-format.js` | JSON format: normalize/validate, legs, polyline codec | pure, Node-safe |
| `js/routing/osrm.js`, `js/routing/index.js` | routing providers (OSRM demo, straight-line) | `route([{lat,lon}...]) -> {coords:[[lon,lat]], distance_m, duration_s}`; `routers.register(id, factory)` |
| `js/geocode/nominatim.js` | place search + reverse | `search(q)`, `reverse(lat,lon)` |
| `js/map/basemaps.js` | basemap registry (dark, light, topo, opentopo, satellite, osm) | `basemaps.register({id,label,layers})` |
| `js/callouts/layer.js` | photo callout rendering (Vox-style polaroids) | `render(trip.callouts)` |
| `js/callouts/providers.js` | **hook for auto landmark detection (none shipped in v1)** | `calloutProviders.register({id,label,suggest({trip,routeCoords,max}) -> Callout[]})` → a "Suggest" button appears |
| `js/camera/shots.js` | camera shot planner for layer 2/3 (Kia-style per-leg zoom in/out + outro) | `planShots(legs) -> [{kind,bounds,move_ms,hold_ms}]` |
| `js/core/hooks.js` | event bus + plugin registry | events `trip:loaded`, `trip:changed`, `route:updated`, `basemap:changed`, `callouts:changed` |

Everything is exposed on `window.RoadTrip` (`loadTrip, getTrip, getRouteLegs, registerPlugin, hooks, setBasemap, setCalloutsEnabled, setCalloutVisible, addVia, planShots`).

Plugin example (layer 2 animation would look like this):
```js
RoadTrip.registerPlugin({ id: "flythrough", setup({ map, hooks, getRouteLegs, planShots }) {
  hooks.on("route:updated", ({ legs }) => console.log(planShots(legs)));
}});
```

## Test
`cd tests && npm i && node smoke.mjs` (headless Chrome via puppeteer-core; serves the folder on :8765).

## Credits / limits
OSRM public demo server (fair use, may rate-limit), Nominatim (1 req/s, search on Enter only), Esri / OpenTopoMap / OSM tiles with attribution shown on map. Photos from Wikimedia Commons with their licenses.
