# Trip JSON format — roadtrip-map v2

One JSON file is a **collection** of road trips. The web app imports it (Import / Paste / drag-and-drop / `?trip=<url>`) and exports the same shape. A legacy v1 file (a single trip, with `stops` at the top level and no `trips` array) is still accepted and wrapped into a one-trip collection.

Full example: [examples/hyd-mumbai-goa.json](examples/hyd-mumbai-goa.json) (two trips).

## Collection

| key | type | required | notes |
|---|---|---|---|
| `format` | `"roadtrip-map"` | yes | fixed string |
| `version` | `2` | yes | bump only on a breaking change |
| `trips` | Trip[] | yes | one entry per road trip; must be non-empty |
| `active` | string | no | id of the trip being edited. Defaults to the first trip |
| `view` | `"focus"` or `"all"` | no | `focus` draws the active trip; `all` draws every trip. Default `focus` |
| `map` | object | no | shared basemap: `{basemap: "dark"\|"light"\|"topo"\|"opentopo"\|"satellite"\|"osm"}` |

## Trip

| key | type | required | notes |
|---|---|---|---|
| `id` | string | yes | unique inside the collection |
| `title` | string | no | |
| `color` | string | no | `#rrggbb`. The app assigns one when missing |
| `dates` | object | no | optional `{start, end}` as `YYYY-MM-DD` |
| `stops` | Stop[] | yes | ordered: first = start, last = end |
| `legs` | Leg[] | no | one per consecutive stop pair; missing legs are created empty |
| `routing` | object | no | `{provider:"osrm", profile:"driving", server:"https://router.project-osrm.org"}`. `provider` may also be `"straight"` or any provider registered in `js/routing/index.js` |
| `callouts` | object | no | `{enabled: bool, items: Callout[]}` |
| `extensions` | object | no | free space for later layers, e.g. `extensions.animation` |

## Stop
```json
{ "id": "bom", "name": "Mumbai", "lat": 19.076, "lon": 72.8777, "stay_nights": 2, "note": "optional" }
```
`id` must be unique within the trip (any string). `lat`/`lon` in WGS84 decimal degrees (`lng` is also accepted on import). Renaming a stop does not move it.

## Leg
```json
{ "from": "hyd", "to": "bom",
  "via": [ { "lat": 18.52, "lon": 73.85, "note": "went through Pune" } ],
  "distance_m": 706278, "duration_s": 32000,
  "geometry": { "key": "...", "polyline": "encoded..." } }
```
- `via` = **route points**: ordered points the route must pass through, so the line follows the road actually taken. Leave empty to let the router choose. They are drawn as small hollow dots, without a number. Optional `name` is shown in the sidebar as “via …”; omit it and the row reads “Route point”. Older files without `name` still load.
- `distance_m`, `duration_s`, `geometry` are **written by the app** (route cache). Agents can omit them. `geometry.polyline` is a Google encoded polyline (precision 5); `geometry.key` fingerprints stops+via+router, and the app re-routes automatically when it no longer matches.
- If `from`/`to` are omitted, legs are matched to stops by position.

## Callout (photo callout)
```json
{ "id": "western-ghats", "title": "Western Ghats", "caption": "Climbing the Sahyadris at Bhor Ghat",
  "kind": "mountain_range", "lat": 18.7667, "lon": 73.3667, "visible": true, "source": "manual",
  "wikidata": "Q4527", "wikipedia": "https://en.wikipedia.org/wiki/Western_Ghats",
  "image": { "url": "https://upload.wikimedia.org/...jpg", "credit": "Author / Wikimedia Commons",
             "license": "CC BY-SA 3.0", "license_url": "https://creativecommons.org/licenses/by-sa/3.0",
             "source_url": "https://commons.wikimedia.org/wiki/File:..." } }
```
- Required: `title`, `lat`, `lon`. `lat/lon` is where the callout's pin points (put it on or near the route).
- `visible` = per-callout toggle; `callouts.enabled` = master toggle for that trip. Both are saved on export.
- `source`: `"manual"`, `"example"`, or `"auto:<provider-id>"` for detector output.
- Keep it minimal: aim for 3–6 callouts per trip, one per major feature.
- Image URLs: Wikimedia Commons thumbs must use a standard width (e.g. `/500px-`), otherwise Commons returns 400. Always fill `credit`/`license` for Commons photos.

## Importing a v1 single-trip file
A document with top-level `stops` and no `trips` array is converted to a collection of one trip. `title`, `stops`, `legs`, `routing`, `callouts`, and `extensions` move onto that trip. `map.basemap` becomes the collection basemap. `version: 1` is accepted.

## Rules for agents producing a file
1. Write a collection: `format`, `version: 2`, and `trips`. 2. Give each trip ordered `stops`, an `id`, and a distinct `color`. 3. Add `dates` when the year matters. 4. Add `legs[].via` only for detours the router would not take. 5. Optional callouts with attribution. 6. Don't write `geometry` unless you computed it with the same router. 7. Validate by loading: `<site>/?trip=<public json url>` or Import.
