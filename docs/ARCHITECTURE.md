# Architecture

This page describes the implementation found in source. Update it when runtime flow, persistence or domain rules change.

## Layers

1. Presentation: static pages in `wwwroot`, REST controllers and `NotificationHub`.
2. Application: `Services/Operations` contains authentication, flight, dispatch, audit and report workflows. Services return `Result` values which controllers translate to HTTP responses.
3. Data: EF Core and SQLite. `SkynetDbContext` maps the project's entities and relationships; enums are stored as strings.

## Runtime state and persistence

`FlightStateStore` is a singleton for active-flight position, direction, progress, status and other runtime fields. Access is protected by a lock. The 50 ms tick updates memory and does not query SQLite. Progress and status are persisted at the configured interval; flights are finalized on landing. `SimulationWorker` restores active flights at startup through `FlightService.LoadRuntimeAsync`.

## Simulation cadence

Defaults in `appsettings.json`:

- Every 50 ms: `FlightStateStore.Advance(realSeconds, TimeScale, climate)` and `FlightTick` broadcast.
- Every second: due departures, simulated-flight scheduling, hazard expiry/reporting, possible fault start, fault progression, anomaly scoring and possible flight event.
- Every five seconds: progress/status persistence.

Departure times use real time. `TimeScale` affects flight movement after takeoff, not the schedule clock. The worker targets scheduled plus airborne simulated flights.

## Flight data sent to the browser

Each `FlightTick` item contains `id`, `callsign`, `lat`, `lon`, `heading`, `plannedHeading`, `track`, `groundSpeedKts`, `altitudeFt`, `crossTrackKm`, `status`, `progress` and `nonCompliant`. Coordinates are decimal degrees; heading and track are degrees; speed is knots; altitude is feet; cross-track error is kilometres; progress is 0 to 1. Waypoints and route ID are not in the tick. `GET /api/flights/{id}` returns the route waypoints.

`heading` is the aircraft nose direction, `plannedHeading` is the route direction at the aircraft, and `track` is the direction of travel over the ground. Crosswind can make heading and track differ. Cross-track error measures deviation from the route.

## Climate and flight dynamics

`SimulationClock` converts real elapsed time to simulated time. `ClimateField` analytically generates temperature, pressure and wind; values are simulated, not measured. Pressure systems drift and meander. Wind is derived from pressure gradients, faded near the equator, augmented by a westerly jet and capped at 75 m/s. `GET /api/climate/grid` returns sampled fields.

Each airborne `FlightRuntime.Step` projects the aircraft onto its route, combines route intercept and wind correction, turns toward the commanded heading, moves by airspeed plus wind, then updates progress, cross-track error and planned heading. Some flights have a navigation quirk: gyro drift, weak wind compensation or sluggish autopilot. Quirks are not sent in `FlightTick`.

## Telemetry, faults and anomaly suspects

`TelemetryModel` builds component readings for engines, fuel, hydraulics, pressurization, navigation/autopilot and airframe. Readings include limits and out-of-range state; the response does not identify a cause. `FaultInjector` starts simulated faults. Permanent faults can raise a generic `TechnicalFault` event; transient faults fade.

Every second the worker scores active-flight readings. On the first threshold crossing it sends dispatcher-only `AnomalySuspected` with flight ID, callsign, score and time. A later clear changes internal state but does not emit `AnomalyCleared`. The dispatcher currently handles neither anomaly events nor telemetry APIs.

## Passenger notices

After an approved route change with an estimated delay of at least five minutes, `PassengerNoticeService` checks existing priority passengers and thresholds. It records notices in `ActivityLog`, sends dispatcher-only `PassengerNotice`, and includes logged notices in flight detail. There is no notice form or frontend event handler yet.

## Routing and route negotiation

`RoutingGraph` builds candidate paths from the current position, destination and hazard geometry. Dijkstra chooses a shortest-distance route; Bellman-Ford applies a soft exposure penalty; A* uses a great-circle heuristic and avoids exposed edges when possible. Route estimates include delay and cost.

Proposals do not change the active route until dispatcher approval. Pilot acceptance may move a proposal to pending dispatcher decision. Simulated pilots can accept automatically; non-compliance may keep the old runtime path and raise an event.

## SignalR and browser flow

`NotificationHub` validates the session token and joins role/user groups. `Notifier` sends all-client, role or user events. The browser's `signalr-client.js` receives events and `dispatcher.js` updates the UI, passes FlightTick snapshots to `MapRenderer` and the active `GlobeView`, and advances `FollowControls`. The selected flight's HUD reads the latest tick plus route and airport details. REST requests go through `api.js`.

The dispatcher handles flight, hazard, event, proposal, message and session events. It does not register handlers for `AnomalySuspected` or `PassengerNotice`, and does not call climate or telemetry endpoints. `dispatcher.html` loads `world-data.js` before `map-renderer.js` for the 2D fallback.

## Globe and compass frontend

The dispatcher can switch between the 2D canvas and a lazy-loaded Three.js globe. `js/globe/globe-view.js` loads `models/Trial to program earth surface/earth_dispatcher.glb` and the shared 787 from `/models`, places flights from `FlightTick`, and draws the selected flight's route from detail waypoints. The Earth mesh is displaced and sampled by `EarthSurface`; `geo.js` maps WGS84 latitude/longitude into its 100-unit scene frame. `js/compass-rose.js` compares planned heading, nose heading and ground track. `Program.cs` serves the model directory locally.

The import map uses local Three.js files under `wwwroot/js/vendor/three/`; the bundle is present in the current project copy. Before importing the globe module, `dispatcher.js` checks for the bundle and reports a specific error if it is unavailable. Each globe start replaces the WebGL canvas so a disposed or context-lost canvas is not reused. The 2D view is the fallback when globe startup fails or the context is lost. Clicking an airport in either view opens the airport card using `GET /api/airports` and the flight list.

Selecting a flight through a list calls `GlobeView.setSelected`, which animates the camera toward the aircraft. The Reset view control returns to the globe overview. Picking an aircraft directly on the globe preserves the current framing. These behaviors are present in source; browser verification remains open.

## Frontend integration status

The follow HUD, follow controls and close-view scenery are connected in source. `dispatcher.html` loads the follow controls; `dispatcher.js` creates `FlightHud` and `FollowControls`, supplies the selected flight and live state, and passes FlightTick snapshots to the active globe. `globe-view.js` owns `CloseView`, which builds and disposes the follow camera, terrain, atmosphere, airport props and country scenery with the globe lifecycle.

`TerrainPatch` uses procedural noise over the displaced Earth surface; `EarthSampler` and `LandMask` estimate land and water from the Earth texture and country geometry. `AirportProps` creates runways and uses a local airport model near the followed aircraft. `LandscapeProps` places sparse imported building sets near populated-place points, avoiding steep ground, coasts and airport approaches. These are illustrative placements, not surveyed airport or city layouts.

Terrain source assets and their sizes are listed in `docs/FRONTEND_ASSESSMENT.md`. `tools/curate-models/curate-models.mjs` and `SceneryLibrary` contain a three-level LOD pipeline, but the generated `models/curated` files are absent and `SceneryLibrary` is not connected to `CloseView`. The running terrain detail is still procedural. `earth-style.js` contains an Earth material shader but is not applied by `GlobeView`.

`FlightStateStore.AltitudeFt` now limits peak altitude using route length and varies the climb/descent fraction with route length. In follow view, `GlobeView` shapes low altitude closer to the ground and samples local relief for clearance. A followed aircraft that lands is retained at its nearby airport until follow ends. These behaviors are confirmed in source only; browser verification remains open.

## Planned operation

The immediate terrain work is to integrate selected curated mountain and cliff assets through LOD in the close view, keeping the high-detail scenery local to the followed aircraft and retaining procedural terrain as a fallback. The current goal and remaining items are in `docs/TODO.md`. Cesium and online terrain imagery are not part of the current plan.
