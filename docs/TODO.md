# Project TODO

This is the current work plan. README.md describes the project; PROJECT_STATE.md maps the source and data flow. The current step is to connect the frontend pieces already started.

## Present in the running source

- ASP.NET Core backend, SQLite domain model, authentication, role checks, routing and dispatch workflows.
- Scheduled departures, runtime restore, in-memory flight simulation and SignalR snapshots.
- Dispatcher login, 2D map, generated country data, schedule view, filters, flight selection and airport card.
- Three.js globe with Earth and 787 models, live aircraft, airport markers, hazards, route rails, direction arrows, selection and 2D fallback.
- Selected-flight camera focus and a Reset view control.
- Local Three.js vendor files.

## Frontend drafts not connected yet

- flight-hud.js and hud.css exist. dispatcher.html loads them and contains a HUD element, but dispatcher.js does not create or update a FlightHud.
- follow-rig.js and the Follow flight button exist, but the globe and dispatcher do not use them.
- terrain-patch.js, earth-sampler.js, noise.js, airport-props.js and atmosphere.js exist, but globe-view.js does not import or instantiate them.
- The terrain patch uses procedural noise and the Earth texture as a land/water visual mask. Real-world elevation accuracy and a DEM are not required for this work.
- Airport props are generated shapes, not airport models. Their placement and scale need to be tuned for the intended close-up view.

Source presence does not confirm runtime behavior. No build or browser check was performed during this source review.

## Next goal: connect the HUD, follow view and local globe scenery

Connect the existing frontend drafts to the current dispatcher, Three.js globe and flight data before starting a broad redesign or a new backend control API.

1. Trace the current selection, FlightTick, flight-detail and globe lifecycle paths. Reuse the actual data and lifecycle rather than adding a parallel state path.
2. Connect FollowRig to the selected aircraft and the Follow flight control. Entering and leaving follow view should be clear; retain globe reset and ordinary orbit controls. Keep aircraft selection synchronized with the map and schedule.
3. Instantiate FlightHud and feed it the selected flight's latest tick, connection state and route/airport metadata. Show real fields with units and clear stale, disconnected and missing-position states.
4. Connect EarthSampler, TerrainPatch and Atmosphere to the existing Earth texture and globe lifecycle. Show local terrain detail in close view and dispose or reuse generated resources correctly. Procedural relief is acceptable; do not block this step on accurate elevation data.
5. Connect AirportProps to real airport coordinates. Keep airport landmarks at their locations and visible in close view. Use country and land geography to place any broader landscape props on land. Keep buildings sparse and low enough that they do not take over the view; use more only in broad populated areas where the scene needs it. Do not scatter buildings over oceans.
6. Inspect FlightRuntime.AltitudeFt before changing it. It currently ramps altitude over the first and last 12% of route progress, independent of route length. Make the smallest change needed so arrivals descend toward the airport and short trips do not unnecessarily climb to full cruise. Keep the existing route, status and landing flow intact.
7. Preserve the 2D map, compass, existing globe appearance at normal zoom, dispatch workflows and approval rules. Do not redesign those parts as part of this integration step.
8. Check resize, changing or losing selection, reconnects, ending follow view, landing, context loss and disposal. Verify the page and close-up behavior in a browser if available; report exactly what was checked.

## Acceptance

- Selecting a flight and entering follow view tracks that aircraft; leaving follow returns to a usable globe overview.
- The HUD updates from live ticks for the selected aircraft and clearly reports stale or unavailable data.
- Close view reveals local terrain and airport landmarks without buildings obscuring most of the landscape.
- Airport props remain on land and in the expected airport area.
- Landing and short-route flights are visibly lower near arrival than long cruise flights.
- The existing 2D map, compass, schedule, airport card and dispatch behavior remain usable.

## Later work

- Direct manual flight-control commands and their role/API contract.
- Automatic traffic conflict detection or avoidance, glowing conflict rails and map conflict zones.
- Telemetry/anomaly UI, climate display, emergency reroute workflow, pilot/manager/admin pages, automated tests and performance measurement.
- Cesium, Cesium ion terrain and Google imagery are not part of the current plan.