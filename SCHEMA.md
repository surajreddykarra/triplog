# Trip JSON format — roadtrip-map v1

One JSON file describes one road trip. The web app imports it (Import / Paste / drag-and-drop / `?trip=<url>`) and exports the same shape.
Only `format`, `stops` are strictly needed; everything else has a default. Unknown keys under `extensions` are kept as-is.

Full example: [examples/hyd-mumbai-goa.json](examples/hyd-mumbai-goa.json)

## Top level

| key | type | required | notes |
|---|---|---|---|
| `format` | `"roadtrip-map"` | yes | fixed string |
| `version` | int | no (1) | bump only on breaking change |
| `title` | string | no | |
| `stops` | Stop[] | yes | ordered: first = start, last = end, middle = destinations / overnight stops |
| `legs` | Leg[] | no | one per consecutive stop pair; missing legs are created empty |
| `routing` | object | no | `{provider:"osrm", profile:"driving", server:"https://router.project-osrm.org"}`. `provider` may also be `"straight"` (straight lines) or any provider registered in `js/routing/index.js` |
| `map` | object | no | `{basemap: "dark"|"light"|"topo"|"opentopo"|"satellite"|"osm"}` |
| `callouts` | object | no | `{enabled: bool, items: Callout[]}` — photo callouts layer |
| `extensions` | object | no | free space for later layers, e.g. `extensions.animation`, `extensions.video` |

## Stop
```json
{ "id": "bom", "name": "Mumbai", "lat": 19.076, "lon": 72.8777, "stay_nights": 2, "note": "optional" }
```
`id` must be unique (any string). `lat`/`lon` in WGS84 decimal degrees (`lng` is also accepted on import).

## Leg
```json
{ "from": "hyd", "to": "bom",
  "via": [ { "lat": 18.52, "lon": 73.85, "note": "went through Pune" } ],
  "distance_m": 706278, "duration_s": 32000,
  "geometry": { "key": "...", "polyline": "encoded..." } }
```
- `via` = **route points**: ordered points the route must pass through, so the line follows the road actually taken. Leave empty to let the router choose.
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
- `visible` = per-callout toggle; `callouts.enabled` = master toggle. Both are saved on export.
- `source`: `"manual"`, `"example"`, or `"auto:<provider-id>"` for detector output.
- Keep it minimal: aim for 3–6 callouts per trip, one per major feature.
- Image URLs: Wikimedia Commons thumbs must use a standard width (e.g. `/500px-`), otherwise Commons returns 400. Always fill `credit`/`license` for Commons photos.

## Rules for agents producing a file
1. Fill `format`, `title`, `stops` (ordered). 2. Add `legs[].via` only for detours the router would not take. 3. Optional callouts with attribution. 4. Don't write `geometry` unless you computed it with the same router. 5. Validate by loading: `<site>/?trip=<public json url>` or Import.
