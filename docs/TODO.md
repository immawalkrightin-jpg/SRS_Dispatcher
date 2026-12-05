# Project TODO

This page tracks source status and remaining work. Source integration and runtime verification are recorded separately.

## Present in source

- ASP.NET Core backend, SQLite domain model, authentication, role checks, routing and dispatch workflows.
- Scheduled departures, runtime restore, in-memory flight simulation and SignalR snapshots.
- Dispatcher login, 2D map, schedule view, filters, flight selection and airport card.
- Three.js globe with Earth and 787 models, live aircraft, airport markers, hazards, route rails, direction arrows, compass, selection and 2D fallback.
- Follow control, follow camera and live flight HUD connected to the selected aircraft.
- Close-view scene connected to the globe lifecycle: displaced Earth sampling, land mask, procedural terrain, atmosphere, airport scenery and sparse country buildings.
- Airport runways are generated from airport coordinates; a local airport model and several city-building sets are loaded on demand near the followed flight. Country placement is sparse and approximate.
- Flight altitude uses a route-length-aware peak and approach profile. The close view lowers the visual altitude near arrival and holds a followed aircraft at its airport after the final landed tick.
- Traffic spreading (`TrafficPlanner`) weights airport pairs, flight levels and departure slots. Separation conflict detection (`ConflictMonitor`) tracks predicted, active and resolved conflicts, with automatic and dispatcher hold/release, a conflict panel, and conflict marks on the 2D map and globe. Spreading is a bias, not a guarantee of collision-free routes.
- Local Three.js vendor files.

## Current goal: improve Earth terrain detail without loading the source models

The active Earth is `models/Trial to program earth surface/earth_dispatcher.glb`, a displaced, textured mesh. Follow view overlays a procedural terrain patch. The downloaded mountain and cliff source models are not yet used in the live scene. Relief candidates range from 12.8 MB to 139.7 MB; the separate 8.9 MB `terrain_ground1.glb` is flat and excluded from curation. Loading the original relief files together would defeat the desktop performance goal.

The model curation script and `SceneryLibrary` define near, regional and distant LOD variants, but the generated `models/curated` directory is absent and `SceneryLibrary` is not wired into `CloseView`. The Earth styling shader also exists but is not applied. See `docs/FRONTEND_ASSESSMENT.md` for the source asset inventory.

Next, curate selected mountain and cliff shapes and connect their LODs to close-view scenery. Keep high detail around the followed aircraft, use lighter regional/distant representations farther away, and retain the procedural patch when curated assets are unavailable. Leave broad terrain visible, keep cities sparse, and preserve the Earth coordinate frame and flight/landing placement. Accurate real-world elevation is not a requirement.

Open checks:

- [ ] Follow and exit work from the selected flight, including the F and Escape keys; the camera returns to a usable globe view.
- [ ] The HUD follows the selected flight and reports connection, stale-data and missing-position states clearly.
- [ ] The close view shows terrain and country scenery without filling the frame with buildings or placing props over water.
- [ ] Curated mountain and cliff scenery is requested by view distance/LOD; raw source GLBs are not loaded as a set.
- [ ] Airport runways and landmarks appear at their airport locations and leave a clear approach and landing area.
- [ ] Short routes stay lower than long cruise routes; arrivals descend visibly; a followed landed aircraft remains parked until follow ends.
- [ ] The 2D map, compass, schedule, airport card, ordinary globe view, selection, reset and dispatch approval flow still work.
- [ ] Resize, reconnect, lost WebGL context, repeated follow/exit and disposal leave no stale scene or broken view.
- [ ] Conflict detection, the conflict panel, hold/release and the conflict marks work in the 2D map and the globe (including follow view). Whether traffic spreading lowers the number of conflicts over a running session is not yet measured.

## Later work

- Manual flight commands and their role/API contract.
- Telemetry/anomaly UI, climate display, emergency reroute workflow, pilot/manager/admin pages, automated tests and performance measurement.
- More detailed target-country and route lighting after the core interactions are connected.
- Cesium, Cesium ion terrain and Google imagery are not part of the current plan.

No build or browser check was performed during this documentation update.
