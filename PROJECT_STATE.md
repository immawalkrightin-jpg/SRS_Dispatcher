# Project State

Checked 2026-12-03. This is a source-level snapshot; this documentation update did not build or browser-test the application. See [docs/TODO.md](docs/TODO.md) for the active goal and [docs/WORKING_NOTES.md](docs/WORKING_NOTES.md) for document ownership.

## 1. Current standing and Milestone 14

### Milestones 1-13

- Milestones 1-10: ASP.NET Core server, SQLite domain model, authentication and roles, routing strategies, dispatch workflows, REST controllers and SignalR are implemented in source.
- Milestone 11: scheduled departures, simulated-flight scheduling and runtime restoration are implemented in source.
- Milestone 12: the dispatcher page and 2D canvas map are implemented. Generated `world-data.js` is loaded by `dispatcher.html` and supplies country geometry to `map-renderer.js`.
- Milestone 13: frontend and 3D asset assessment exists in `docs/FRONTEND_ASSESSMENT.md`.
- Additional backend simulation work is in source: climate-driven movement, flight quirks, injected component faults, telemetry, anomaly-suspect scoring, and passenger notices. These are not yet surfaced in the dispatcher UI.

The `SimulationWorker` call to `FlightStateStore.Advance` is now `Advance(delta, TimeScale, climate)`, and the required services are registered in `Program.cs`. This corrects the earlier signature and double-scaling mismatch.

The local Three.js vendor bundle is present in this project copy. No build or browser check was run during the 2026-12-03 documentation review.

### Milestone 14: Compass Rose and Directional Rails

The 2D/3D switch, Three.js Earth and aircraft scene, route rails, direction indicators, compass, airport card, selection, fallback and disposal code are present. The local vendor bundle is present. Selecting a flight from a list focuses the globe camera; Reset view returns to the overview. Clicking an aircraft on the globe keeps the current framing. Browser behavior and geographic calibration remain unverified.

### Milestone 15: Workspace and airport information

The schedule view, filters, selection paths and airport card are present in source. Browser behavior remains unverified.

### Frontend integration drafts

New HUD and globe modules are present in source, but they are not connected to the running scene. dispatcher.html loads the HUD CSS and script, adds a HUD element and includes a hidden Follow flight button. dispatcher.js does not instantiate the HUD, feed it FlightTick data or handle the follow control. globe-view.js does not import FollowRig, TerrainPatch, EarthSampler, AirportProps or Atmosphere.

TerrainPatch combines procedural noise with a color-based land/water mask from the Earth image; it does not use elevation data. AirportProps creates generic runways and buildings around airport coordinates. No new model or elevation dataset was added. See docs/FRONTEND_ASSESSMENT.md for the visual scope.

### Current direction

The next step is to connect the HUD, follow camera and close-up scenery to existing dispatcher, globe and flight data. Check the existing progress-based altitude profile and make arrivals and short trips low enough to show airport areas. Preserve the 2D map, compass and current globe overview. Direct manual flight commands remain later work; see docs/TODO.md.

## 2. Architecture and data flow

`SimulationWorker` measures real elapsed seconds, calls `FlightStateStore.Advance(delta, TimeScale, ClimateField)`, snapshots memory state and broadcasts `FlightTick` through `Notifier` every 50 ms by default. Slower one-second work handles departures, spawning, hazards, fault progression, anomaly scoring and events. Dirty progress/status is persisted every five seconds by default.

`NotificationHub` authenticates a session token and assigns role/user groups. signalr-client.js speaks the SignalR JSON protocol over WebSocket. dispatcher.js handles current flight, hazard, proposal, message and session events and sends FlightTick lists to MapRenderer and, when created, the active GlobeView. The HUD draft does not receive ticks yet. api.js supplies authenticated REST requests. The dispatcher currently has no handlers for `AnomalySuspected` or `PassengerNotice` and does not call climate or telemetry APIs.

Each `FlightTick` aircraft object contains:

- `id`, `callsign`
- `lat`, `lon`: decimal degrees
- `heading`, `plannedHeading`, `track`: degrees
- `groundSpeedKts`: knots; `altitudeFt`: feet
- `crossTrackKm`: kilometres; `progress`: 0 to 1
- `status`, `nonCompliant`: flight state and approved-route compliance

Route geometry is in `GET /api/flights/{id}` as ordered `{lat, lon}` waypoints. `GET /api/flights/{id}/telemetry`, `GET /api/telemetry/suspects`, and `/api/climate/*` expose the backend simulation models. Details are in `docs/API.md`.

## 3. File-by-file map

Paths are repository-relative. `Complete` means the file has a source implementation; it does not mean the browser/runtime has been verified. `Partial` means a wiring or milestone gap is known. No test project is present.

### Repository root

- `README.md` - project overview and run steps | Key sections: application, roles, stack, direction | Status: Complete
- `PROJECT_STATE.md` - current status, data flow and file map | Key sections: M14, contracts, file inventory | Status: Complete
- `SkynetDispatch.sln` - solution entry point | Key content: server project | Status: Complete
- `.gitignore` - excludes build output, local database and user files | Key rules: `bin/`, `obj/`, `*.db` | Status: Complete

### `src/SkynetDispatch.Server` configuration and startup

- `SkynetDispatch.Server.csproj` - .NET 8 web project and EF Core SQLite dependencies | Key config: target framework, package references | Status: Complete
- `Program.cs` - DI, DB initialization/seeding, static files, `/models`, startup warnings for missing models or Three.js bundle, controllers and hub | Key functions: service registrations, `FindModelsDirectory` | Status: Complete; not compiled since the last edit
- `appsettings.json` - Kestrel, SQLite and simulation rates | Key section: `Simulation` | Status: Complete
- `Properties/launchSettings.json` - local launch profiles | Key config: development URLs/environment | Status: Complete

### `Controllers`

- `Controllers/SkynetController.cs` - shared auth context and result-to-HTTP conversion | Key helpers: current user, `From(Result)` | Status: Complete
- `Controllers/AuthController.cs` - login, session takeover, logout and current user | Key routes: `/api/auth/*` | Status: Complete
- `Controllers/AdminController.cs` - admin CRUD for users, airports and aircraft | Key routes: `/api/admin/*` | Status: Complete
- `Controllers/FlightsController.cs` - flight detail/list, dispatch actions, reference data, climate and telemetry | Key routes: `/api/flights/*`, `/api/climate/*`, `/api/telemetry/*` | Status: Complete
- `Controllers/ClimateController.cs` - climate grid and point sample APIs | Key routes: `grid`, `sample` | Status: Complete
- `Controllers/ReportsController.cs` - manager/admin report summary | Key route: `/api/reports/summary` | Status: Complete
- `Controllers/SimulationController.cs` - dispatcher/admin manual hazard and event controls | Key routes: `/api/simulation/*` | Status: Complete

### `Domain`

- `Domain/Geo.cs` - spherical geometry helpers | Key functions: distance, bearing, interpolation, offsets | Status: Complete
- `Domain/Enums/DomainEnums.cs` - roles, flight/hazard/event/proposal and passenger enums | Key exports: domain enums | Status: Complete
- `Domain/Entities/User.cs` - account identity, role and password data | Key entity: `User` | Status: Complete
- `Domain/Entities/Session.cs` - sign-in session and token lifecycle data | Key entity: `Session` | Status: Complete
- `Domain/Entities/Airport.cs` - airport location, status and alternate flag | Key entity: `Airport` | Status: Complete
- `Domain/Entities/Aircraft.cs` - aircraft registration, model, capacity, range and status | Key entity: `Aircraft` | Status: Complete
- `Domain/Entities/Route.cs` - origin/destination and route cost/distance | Key entity: `Route` | Status: Complete
- `Domain/Entities/Waypoint.cs` - ordered route coordinates | Key entity: `Waypoint` | Status: Complete
- `Domain/Entities/Flight.cs` - scheduled/active flight and domain relationships | Key entity: `Flight` | Status: Complete
- `Domain/Entities/Briefing.cs` - pilot's pre-flight heading, altitude, speed and notes | Key entity: `Briefing` | Status: Complete
- `Domain/Entities/PriorityPassenger.cs` - passenger category, importance and consequence note | Key entity: `PriorityPassenger` | Status: Complete
- `Domain/Entities/WeatherStation.cs` - hazard-reporting station location | Key entity: `WeatherStation` | Status: Complete
- `Domain/Entities/Hazard.cs` - simulated hazard geometry, severity and lifetime | Key entity: `Hazard` | Status: Complete
- `Domain/Entities/HazardAlert.cs` - hazard/flight crossing and dispatcher decision | Key entity: `HazardAlert` | Status: Complete
- `Domain/Entities/FlightEvent.cs` - operational event and resolution state | Key entity: `FlightEvent` | Status: Complete
- `Domain/Entities/RouteProposal.cs` - proposed route, cost/delay and approval state | Key entity: `RouteProposal` | Status: Complete
- `Domain/Entities/Message.cs` - dispatcher/pilot messages and feedback | Key entity: `Message` | Status: Complete
- `Domain/Entities/ActivityLog.cs` - audit entries, including passenger notice records | Key entity: `ActivityLog` | Status: Complete

### `Infrastructure`

- `Infrastructure/Data/SkynetDbContext.cs` - EF Core sets, relationships, constraints and enum conversion | Key type: `SkynetDbContext` | Status: Complete
- `Infrastructure/Data/DbSeeder.cs` - development users and reference data | Key function: `Seed` | Status: Complete
- `Infrastructure/Security/AuthorizeRoleAttribute.cs` - controller role authorization filter | Key type: `AuthorizeRoleAttribute` | Status: Complete
- `Infrastructure/Security/PasswordHasher.cs` - PBKDF2 password hashing and verification | Key methods: hash, verify | Status: Complete

### `Hubs`

- `Hubs/NotificationHub.cs` - validates hub session and joins role/user groups | Key lifecycle: connect/disconnect | Status: Complete
- `Hubs/Notifier.cs` - sends all-client, role and user notifications | Key methods: `ToAll`, `ToRole`, `ToUser` | Status: Complete

### `Services/Operations`

- `Services/Operations/Result.cs` - typed operation success/failure result | Key type: `Result` | Status: Complete
- `Services/Operations/Requests.cs` - controller request payload records | Key exports: command DTOs | Status: Complete
- `Services/Operations/Views.cs` - service response/view records | Key exports: response DTOs | Status: Complete
- `Services/Operations/AuditService.cs` - activity log writes and report aggregation | Key methods: log, summary | Status: Complete
- `Services/Operations/AuthService.cs` - credentials, sessions, takeover and online users | Key methods: login, logout, current session | Status: Complete
- `Services/Operations/FlightService.cs` - flight lifecycle, briefing, runtime restore, list/detail and notices | Key methods: depart, `LoadRuntimeAsync`, `GetDetailAsync` | Status: Complete
- `Services/Operations/DispatchService.cs` - hazard/event response and proposal negotiation/approval | Key methods: options, send, decide/apply | Status: Complete
- `Services/Operations/PassengerNoticeService.cs` - priority-passenger delay classification and notice delivery | Key method: `GenerateAsync` | Status: Complete

### `Services/Routing`

- `Services/Routing/IRoutingStrategy.cs` - routing algorithm contract | Key method: route calculation | Status: Complete
- `Services/Routing/ShortestPathStrategy.cs` - Dijkstra distance route | Key strategy: `ShortestPathStrategy` | Status: Complete
- `Services/Routing/BellmanFordStrategy.cs` - route with soft hazard exposure penalty | Key strategy: `BellmanFordStrategy` | Status: Complete
- `Services/Routing/AStarStrategy.cs` - heuristic route with hazard avoidance | Key strategy: `AStarStrategy` | Status: Complete
- `Services/Routing/RoutingGraph.cs` - graph construction from airports/hazards | Key type: `RoutingGraph` | Status: Complete
- `Services/Routing/RouteBuilder.cs` - converts route points into persisted route/waypoints | Key type: `RouteBuilder` | Status: Complete
- `Services/Routing/RoutingService.cs` - selects strategy and estimates route delay/cost | Key type: `RoutingService` | Status: Complete

### `Services/Simulation`

- `Services/Simulation/SimulationOptions.cs` - configured tick, spawn, fault and anomaly rates | Key type: `SimulationOptions` | Status: Complete
- `Services/Simulation/SimulationClock.cs` - simulated time based on real elapsed time and scale | Key type: `SimulationClock` | Status: Complete
- `Services/Simulation/ClimateField.cs` - analytic temperature, pressure and wind samples | Key methods: `Sample`, `PressureAt` | Status: Complete
- `Services/Simulation/FlightStateStore.cs` - locked in-memory runtime store and tick snapshot | Key methods: `Advance`, `Snapshot`, fault/anomaly state | Status: Complete
- `Services/Simulation/EventGenerator.cs` - simulated flights, hazards/events and route non-compliance | Key methods: generation and event selection | Status: Complete
- `Services/Simulation/WeatherService.cs` - hazard persistence, expiry and flight intersection alerts | Key methods: report, active hazards, response | Status: Complete
- `Services/Simulation/FaultModel.cs` - fault scenario kind, side, severity and progression | Key type: `FaultScenario` | Status: Complete
- `Services/Simulation/FaultInjector.cs` - probabilistic fault starts on active flights | Key method: `TryStart` | Status: Complete
- `Services/Simulation/TelemetryModel.cs` - component readings, limits and anomaly score | Key method: `Build` | Status: Complete
- `Services/Simulation/TelemetryService.cs` - telemetry, suspect list and scoring API support | Key methods: `Snapshot`, `Suspects`, `Score` | Status: Complete
- `Services/Simulation/SimulationWorker.cs` - tick loop, SignalR broadcast, departures, persistence, faults and anomalies | Key methods: `ExecuteAsync`, `PerSecondAsync` | Status: Partial; no `AnomalyCleared` event

### `wwwroot/*.html`, `wwwroot/css` and `wwwroot/js`

- `wwwroot/index.html` - login page | Key integration: `api.js`, `login.js` | Status: Complete
- wwwroot/dispatcher.html - dispatcher console, 2D/3D switch, HUD element, hidden Follow flight button, airport card and import map | Key integration: globe UI and local scripts | Status: Partial; HUD loaded but not connected to dispatcher
- `wwwroot/css/main.css` - shared page layout, colors and controls | Key styles: global shell/forms | Status: Complete
- `wwwroot/css/map.css` - 2D map, markers and map overlays | Key styles: canvas/map elements | Status: Complete
- `wwwroot/css/terminal.css` - flight terminal, tables, messages and status panels | Key styles: dispatcher detail panels | Status: Complete
- `wwwroot/css/globe.css` - globe view switch, canvases, compass panel and airport card | Key styles: `.globe-wrap`, `.compass-panel`, `.airport-card` | Status: Complete
- wwwroot/css/hud.css - follow-view HUD overlay | Key selectors: flight-hud, hud-id, hud-link | Status: Draft; HUD not instantiated
- `wwwroot/js/api.js` - authenticated REST wrapper and session handling | Key methods: get/post/put/delete, clear | Status: Complete
- `wwwroot/js/login.js` - login and session takeover UI | Key handlers: submit/takeover | Status: Complete
- `wwwroot/js/compass-rose.js` - selected-flight direction dial and numeric readouts | Key class: `CompassRose` | Status: Complete
- `wwwroot/js/globe/geo.js` - Earth coordinate frame, lat/lon conversion, bearing and route geometry | Key exports: `geoToVec`, `localFrame`, `greatCirclePath` | Status: Complete
- wwwroot/js/globe/globe-view.js - active Three.js Earth, aircraft, hazards, airport markers, rails, focus/reset, picking and cleanup | Key class: GlobeView | Status: Source present; new globe modules not connected
- wwwroot/js/globe/follow-rig.js - follow-camera pose, transitions, orbit and zoom input | Key class: FollowRig | Status: Draft; not imported
- wwwroot/js/globe/terrain-patch.js - close-up procedural terrain patch | Key class: TerrainPatch | Status: Draft; not imported
- wwwroot/js/globe/earth-sampler.js - samples Earth image colors and estimates a water mask | Key class: EarthSampler | Status: Draft; not imported
- wwwroot/js/globe/noise.js - procedural noise helpers for terrain appearance | Key exports: valueNoise3, fbm3, ridged3, periodic2, smoothstep | Status: Draft; used only by unconnected terrain module
- wwwroot/js/globe/airport-props.js - generated runway and building placeholders around airport coordinates | Key class: AirportProps | Status: Draft; not imported
- wwwroot/js/globe/atmosphere.js - Three.js atmosphere shader shell | Key class: Atmosphere | Status: Draft; not imported
- `wwwroot/js/signalr-client.js` - SignalR JSON-over-WebSocket client and event registry | Key methods: `on`, `connect` | Status: Partial; client can receive events, UI lacks newer event handlers
- wwwroot/js/dispatcher.js - dispatcher state, view switching, lazy globe loading, live synchronization, airport card and existing commands | Key integration: enableGlobe, showMode, selection, showAirport | Status: Partial; no HUD or Follow flight wiring
- wwwroot/js/flight-hud.js - canvas HUD for selected-flight status, direction, speed, altitude, progress and cross-track error | Key class: FlightHud | Status: Draft; loaded but not instantiated
- `wwwroot/js/map-renderer.js` - 2D canvas geography, flights, hazards, route preview and airport picking | Key class: `MapRenderer` | Status: Complete
- `wwwroot/js/world-data.js` - generated country rings and labels for the 2D renderer | Key export: `WorldData` global | Status: Complete

### Models and tools

- `models/earth.glb` - Earth mesh, cloud shell and textures | Used for: globe scene | Status: Complete; source loader present
- `models/boeing_787_dreamliner.glb` - shared aircraft model | Used for: live globe aircraft | Status: Complete; source loader present
- `models/british_airways_boeing_747-400.glb` - detailed aircraft model, about 34 MB | Use cautiously: heavy for a repeated fleet | Status: Complete; not used in globe
- `models/earths_dance_with_cyclones._drone_show.glb` - large cyclone/drone-show scene | Use: reference/loading experience only | Status: Complete; not used in globe
- `tools/build-map/build-map.mjs` - clips/simplifies Natural Earth country shapes and writes `world-data.js` | Key output: generated browser global | Status: Complete
- `tools/build-map/package.json` - map builder npm scripts and dependencies | Key script: `build` | Status: Complete
- `tools/build-map/package-lock.json` - pinned map builder dependencies | Key content: npm lockfile | Status: Complete
- `tools/vendor-three/package.json` - pinned Three.js 0.170.0 vendor dependency | Key script: `vendor` | Status: Complete
- `tools/vendor-three/vendor-three.mjs` - copies Three.js module/loaders/controls into `wwwroot/js/vendor/three` | Key output: import-map assets | Status: Complete; output files present
- `tools/vendor-three/.gitignore` - keeps `node_modules/` out of Git while the vendored output is committed | Key rule: `node_modules/` | Status: Complete

### `docs`

- `docs/ARCHITECTURE.md` - runtime, movement, data flow and domain rules | Key sections: ticks, faults, routes | Status: Complete
- `docs/API.md` - REST routes, roles, payloads and hub events | Key sections: flights, climate, telemetry | Status: Complete
- `docs/FRONTEND_ASSESSMENT.md` - assets, references and UI integration constraints | Key sections: models, M14 gaps | Status: Complete
- `docs/TODO.md` - completed source work and remaining milestones | Key sections: M14 and later | Status: Complete
- `docs/WORKING_NOTES.md` - documentation update rules | Key sections: tone, evidence, handoff | Status: Complete
- `docs/MILESTONE_14_PROMPT.md` - M14 status note; not an active task prompt | Key sections: source status and verification | Status: Complete

## 4. Completed and remaining checklist

Present in source:

- Backend, database model, roles, authentication and session takeover.
- Routing strategies and dispatcher-approved route proposal workflow.
- Dispatcher login, 2D operations map, schedule view, airport card and selection.
- Scheduled departures, climate-driven movement, injected faults, telemetry and anomaly-suspect scoring.
- Three.js Earth and aircraft models, local vendor files, globe camera focus/reset, route rails and compass.

Current open work:

- [ ] Connect FlightHud and FollowRig to dispatcher selection, live ticks and globe controls.
- [ ] Connect procedural terrain, Earth sampling, atmosphere and airport props to the globe lifecycle; keep scenery sparse and correctly placed.
- [ ] Verify arrival descent and short-route altitude; adjust the existing progress-based profile only as needed.
- [ ] Browser checks for map and globe, follow/exit/reset, HUD freshness, close-up scenery, airport placement, resize, fallback and cleanup.
- [ ] Later: direct manual flight controls, telemetry/anomaly UI, climate display, emergency reroute workflow, pilot/manager/admin pages, automated tests and performance measurement.
## 5. Known issues and technical debt

- The dispatcher does not display telemetry or handle `AnomalySuspected` and `PassengerNotice`; `AnomalyCleared` is not emitted.
- This checkout's models directory contains no alternate Earth model or elevation dataset. The current globe uses models/earth.glb.
- No build or browser verification was performed during this documentation update.
