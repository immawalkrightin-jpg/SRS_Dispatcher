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

`NotificationHub` validates the session token and joins role/user groups. `Notifier` sends all-client, role or user events. The browser's `signalr-client.js` receives events and `dispatcher.js` updates the current UI and passes flight snapshots to `MapRenderer` in `map-renderer.js`. REST requests go through `api.js`.

The dispatcher handles flight, hazard, event, proposal, message and session events. It does not register handlers for `AnomalySuspected` or `PassengerNotice`, and does not call climate or telemetry endpoints. `dispatcher.html` loads `world-data.js` before `map-renderer.js` for the 2D fallback.

## Globe and compass frontend

The dispatcher can switch between the 2D canvas and a lazy-loaded Three.js globe. `js/globe/globe-view.js` loads Earth and the shared 787 from `/models`, places flights from `FlightTick`, and draws the selected flight's route from detail waypoints. `js/globe/geo.js` defines the globe coordinate frame and spherical paths. `js/compass-rose.js` compares planned heading, nose heading and ground track for the selected flight. `Program.cs` serves the model directory locally.

The import map uses local Three.js files under `wwwroot/js/vendor/three/`; the bundle is present in the current project copy. Before importing the globe module, `dispatcher.js` checks for the bundle and reports a specific error if it is unavailable. Each globe start replaces the WebGL canvas so a disposed or context-lost canvas is not reused. The 2D view is the fallback when globe startup fails or the context is lost. Clicking an airport in either view opens the airport card using `GET /api/airports` and the flight list.

Selecting a flight through a list calls `GlobeView.setSelected`, which animates the camera toward the aircraft. The Reset view control returns to the globe overview. Picking an aircraft directly on the globe preserves the current framing. These behaviors are present in source; browser verification remains open.

## Frontend integration status

The active globe still uses globe-view.js, geo.js and the existing Three.js assets. New source drafts are present but are not connected to the active scene: FlightHud is loaded by dispatcher.html but is not created or fed by dispatcher.js; FollowRig, TerrainPatch, EarthSampler, AirportProps and Atmosphere are not imported by globe-view.js.

TerrainPatch derives visual land relief from procedural noise and a color-based land/water mask sampled from the Earth image. It does not read elevation data. Real elevation accuracy is outside the current goal. Airport props are generated from airport coordinates and should remain sparse enough to leave most of the local landscape visible.

FlightRuntime.AltitudeFt currently ramps up over the first 12% and down over the last 12% of route progress. Because this is progress-based rather than distance-based, short-route behavior needs review. The integration work should keep arrivals visibly lower near the airport and avoid sending short trips unnecessarily high.

## Planned operation

The next implementation step is to connect the HUD, follow camera, local terrain and airport scenery drafts to the existing flight stream and globe lifecycle. Preserve the 2D map, compass, current globe overview and dispatch approval flow. Direct manual aircraft commands and their backend/API contract remain later work. See docs/TODO.md.