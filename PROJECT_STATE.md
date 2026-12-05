# Project State

Checked 2026-12-04. This is a source and asset inventory; no build or browser rendering was performed. See [docs/TODO.md](docs/TODO.md) for the active terrain goal and [docs/WORKING_NOTES.md](docs/WORKING_NOTES.md) for document ownership.

## 1. Current standing and Milestone 14

### Milestones 1-13

- Milestones 1-10: ASP.NET Core server, SQLite domain model, authentication and roles, routing strategies, dispatch workflows, REST controllers and SignalR are implemented in source.
- Milestone 11: scheduled departures, simulated-flight scheduling and runtime restoration are implemented in source.
- Milestone 12: the dispatcher page and 2D canvas map are implemented. Generated `world-data.js` is loaded by `dispatcher.html` and supplies country geometry to `map-renderer.js`.
- Milestone 13: frontend and 3D asset assessment exists in `docs/FRONTEND_ASSESSMENT.md`.
- Additional backend simulation work is in source: climate-driven movement, flight quirks, injected component faults, telemetry, anomaly-suspect scoring, and passenger notices. These are not yet surfaced in the dispatcher UI.

The `SimulationWorker` call to `FlightStateStore.Advance` is now `Advance(delta, TimeScale, climate)`, and the required services are registered in `Program.cs`. This corrects the earlier signature and double-scaling mismatch.

The local Three.js vendor bundle is present in this project copy. No build or browser check was run during the 2026-12-04 documentation review.

### Milestone 14: Compass Rose and Directional Rails

The 2D/3D switch, Three.js Earth and aircraft scene, route rails, direction indicators, compass, airport card, selection, fallback and disposal code are present. The local vendor bundle is present. Selecting a flight from a list focuses the globe camera; Reset view returns to the overview. Clicking an aircraft on the globe keeps the current framing. Browser behavior and geographic calibration remain unverified.

### Milestone 15: Workspace and airport information

The schedule view, filters, selection paths and airport card are present in source. Browser behavior remains unverified.

### Close-view and follow integration

The follow HUD, follow controls and close-view scenery are connected in source. `dispatcher.html` loads the HUD and `follow-controls.js`; `dispatcher.js` creates `FlightHud` and `FollowControls`, feeds the selected flight's latest tick and connection state, and passes tick snapshots to the active `GlobeView`.

`GlobeView` loads `models/Trial to program earth surface/earth_dispatcher.glb`, bakes its 541 by 271 displaced mesh into a radius-100 scene, and samples its vertex heights with `EarthSurface`. `CloseView` connects `FollowRig`, `EarthSampler`, `LandMask`, procedural `TerrainPatch`, `AirportProps`, `LandscapeProps` and `Atmosphere`. Imported airport and city-building assets are used selectively in close view. Downloaded mountain and cliff models are not yet rendered.

A terrain curation script and a three-level `SceneryLibrary` exist, but there are no generated files under `models/curated`, and the library is not wired into `CloseView`. `earth-style.js` is present but its styling function is not called. The active Earth therefore has its texture and displaced geometry but not that extra shader styling. Details and asset sizes are in `docs/FRONTEND_ASSESSMENT.md`.

`FlightStateStore` now limits peak altitude by route length and uses a route-dependent climb/descent fraction. In follow view, the globe lowers the visual approach profile and samples nearby relief for clearance. A followed aircraft is held at its nearby airport after its final landed tick until follow ends. This is source status; browser behavior has not been verified.

### Current direction

The follow/HUD integration is present in source. The active terrain task is to curate selected mountain and cliff models into LOD variants and connect them to close view without loading the heavy source assets together. Keep the current Earth mesh and procedural terrain as the base/fallback, and keep buildings and detailed scenery concentrated near the followed aircraft. Runtime appearance remains for the user to check. Manual flight commands are later work. Traffic spreading (`TrafficPlanner`), separation conflict detection (`ConflictMonitor`), dispatcher hold/release and conflict marks are present in source; spreading biases flight generation but does not guarantee collision-free routes. Cesium and online terrain imagery are outside the current plan.

## 2. Architecture and data flow

`SimulationWorker` measures real elapsed seconds, calls `FlightStateStore.Advance(delta, TimeScale, ClimateField)`, snapshots memory state and broadcasts `FlightTick` through `Notifier` every 50 ms by default. Slower one-second work handles departures, spawning, hazards, fault progression, anomaly scoring and events. Dirty progress/status is persisted every five seconds by default.

`NotificationHub` authenticates a session token and assigns role/user groups. signalr-client.js speaks the SignalR JSON protocol over WebSocket. dispatcher.js handles current flight, hazard, proposal, message and session events and sends FlightTick lists to MapRenderer and the active GlobeView. FollowControls updates FlightHud from the selected flight's latest tick, connection state and route/airport details. api.js supplies authenticated REST requests. The dispatcher currently has no handlers for `AnomalySuspected` or `PassengerNotice` and does not call climate or telemetry APIs.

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
- `wwwroot/dispatcher.html` - dispatcher console, 2D/3D switch, HUD, follow button, airport card and import map | Key integration: globe UI and local scripts | Status: Complete in source; browser unverified
- `wwwroot/css/main.css` - shared page layout, colors and controls | Key styles: global shell/forms | Status: Complete
- `wwwroot/css/map.css` - 2D map, markers and map overlays | Key styles: canvas/map elements | Status: Complete
- `wwwroot/css/terminal.css` - flight terminal, tables, messages and status panels | Key styles: dispatcher detail panels | Status: Complete
- `wwwroot/css/globe.css` - globe view switch, canvases, compass panel and airport card | Key styles: `.globe-wrap`, `.compass-panel`, `.airport-card` | Status: Complete
- `wwwroot/css/hud.css` - follow-view HUD overlay | Key selectors: flight-hud, hud-id, hud-link | Status: Complete in source
- `wwwroot/js/api.js` - authenticated REST wrapper and session handling | Key methods: get/post/put/delete, clear | Status: Complete
- `wwwroot/js/login.js` - login and session takeover UI | Key handlers: submit/takeover | Status: Complete
- `wwwroot/js/compass-rose.js` - selected-flight direction dial and numeric readouts | Key class: `CompassRose` | Status: Complete
- `wwwroot/js/globe/geo.js` - Earth coordinate frame, lat/lon conversion, bearing and route geometry | Key exports: `geoToVec`, `localFrame`, `greatCirclePath` | Status: Complete
- `wwwroot/js/globe/globe-view.js` - Three.js Earth, aircraft, hazards, airport markers, rails, selection, follow integration and cleanup | Key class: `GlobeView` | Status: Complete in source; browser unverified
- `wwwroot/js/globe/close-view.js` - follow-view composition, terrain/props lifecycle, relief sampling and camera updates | Key class: `CloseView` | Status: Complete in source
- `wwwroot/js/globe/follow-rig.js` - follow-camera pose, transitions, orbit and zoom input | Key class: `FollowRig` | Status: Complete in source
- `wwwroot/js/globe/terrain-patch.js` - procedural close-view terrain patch | Key class: `TerrainPatch` | Status: Complete in source
- `wwwroot/js/globe/earth-surface.js` - samples displaced Earth mesh heights | Key class: `EarthSurface` | Status: Complete
- `wwwroot/js/globe/earth-style.js` - optional elevation/slope color shader for Earth | Key export: `stylizeEarthMaterial` | Status: Partial; not applied to active Earth
- `wwwroot/js/globe/model-scale.js` - central aircraft/building scale and ground-clearance values | Key exports: `modelLength`, `markerLength` | Status: Complete in source
- `wwwroot/js/globe/asset-library.js` - lazy airport/building/place asset loading and instanced templates | Key exports: `AssetLibrary`, `EARTH_FILE`, `ASSET_FILES` | Status: Complete in source
- `wwwroot/js/globe/scenery-library.js` - curated terrain asset LOD loading and memory budgets | Key class: `SceneryLibrary` | Status: Partial; not connected to `CloseView`, curated outputs absent
- `wwwroot/js/globe/earth-sampler.js` - samples Earth image colors and estimates water coverage | Key class: `EarthSampler` | Status: Complete in source
- `wwwroot/js/globe/land-mask.js` - combines country outlines and Earth texture estimates for land placement | Key class: `LandMask` | Status: Complete in source
- `wwwroot/js/globe/noise.js` - procedural terrain and smoothing helpers | Key exports: `valueNoise3`, `fbm3`, `ridged3`, `periodic2`, `smoothstep` | Status: Complete in source
- `wwwroot/js/globe/airport-props.js` - generated runways and an on-demand airport model near the followed flight | Key class: `AirportProps` | Status: Complete in source
- `wwwroot/js/globe/landscape-props.js` - sparse, land-only lowland scenery outside airport areas | Key class: `LandscapeProps` | Status: Complete in source
- `wwwroot/js/globe/atmosphere.js` - Three.js atmosphere shell | Key class: `Atmosphere` | Status: Complete in source
- `wwwroot/js/follow-controls.js` - follow button, keyboard control, live HUD feed and landed state | Key class: `FollowControls` | Status: Complete in source
- `wwwroot/js/signalr-client.js` - SignalR JSON-over-WebSocket client and event registry | Key methods: `on`, `connect` | Status: Partial; client can receive events, UI lacks newer event handlers
- `wwwroot/js/dispatcher.js` - dispatcher state, view switching, lazy globe loading, live synchronization, follow/HUD, airport card and commands | Key integration: `enableGlobe`, `showMode`, selection, `showAirport` | Status: Partial; telemetry and newer event UI is absent
- `wwwroot/js/flight-hud.js` - live selected-flight status, direction, speed, altitude, progress and cross-track display | Key class: `FlightHud` | Status: Complete in source
- `wwwroot/js/map-renderer.js` - 2D canvas geography, flights, hazards, route preview and airport picking | Key class: `MapRenderer` | Status: Complete
- `wwwroot/js/world-data.js` - generated country rings and labels for the 2D renderer | Key export: `WorldData` global | Status: Complete

### Models and tools

- `models/Trial to program earth surface/earth_dispatcher.glb` - displaced Earth terrain mesh and map | Used for: active globe Earth | Status: Complete in source
- `models/earth.glb` - older Earth model | Used for: none in the active globe loader | Status: Present, unused
- Mountain/cliff source GLBs in `models/` - eleven relief candidates, 12.8 to 139.7 MB; flat `terrain_ground1.glb` (8.9 MB) is excluded | Intended for: curated close-view relief | Status: Present, not loaded; see `docs/FRONTEND_ASSESSMENT.md` for names and sizes
- `models/curated/` - generated near/regional/distant terrain variants and manifest | Used for: `SceneryLibrary` | Status: Absent
- `models/boeing_787_dreamliner.glb` - shared aircraft model | Used for: live globe aircraft | Status: Complete; source loader present
- `models/british_airways_boeing_747-400.glb` - detailed aircraft model, about 34 MB | Use cautiously: heavy for a repeated fleet | Status: Complete; not used in globe
- `models/earths_dance_with_cyclones._drone_show.glb` - large cyclone/drone-show scene | Use: reference/loading experience only | Status: Complete; not used in globe
- `tools/build-map/build-map.mjs` - clips/simplifies Natural Earth country shapes and writes `world-data.js` | Key output: generated browser global | Status: Complete
- `tools/build-map/package.json` - map builder npm scripts and dependencies | Key script: `build` | Status: Complete
- `tools/build-map/package-lock.json` - pinned map builder dependencies | Key content: npm lockfile | Status: Complete
- `tools/vendor-three/package.json` - pinned Three.js 0.170.0 vendor dependency | Key script: `vendor` | Status: Complete
- `tools/vendor-three/vendor-three.mjs` - copies Three.js module/loaders/controls into `wwwroot/js/vendor/three` | Key output: import-map assets | Status: Complete; output files present
- `tools/vendor-three/.gitignore` - keeps `node_modules/` out of Git while the vendored output is committed | Key rule: `node_modules/` | Status: Complete
- `tools/curate-models/curate-models.mjs` - splits, trims and simplifies terrain GLBs into three texture/triangle LODs | Key output: `models/curated/manifest.json` and GLBs | Status: Present; output not generated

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

- [ ] Browser-check follow/exit, keyboard controls, camera transition and HUD freshness/connection states.
- [ ] Browser-check terrain, airport props and sparse country scenery for placement, scale, water exclusion and visual clearance.
- [ ] Browser-check short-route altitude, arrival descent and the held landed aircraft.
- [ ] Confirm the 2D map, compass, schedule, selection, ordinary globe view, reset and dispatch approval flow remain usable.
- [ ] Check resize, reconnect, context loss, repeated follow/exit and cleanup.
- [ ] Browser-check conflict detection, the conflict panel, hold/release, and the conflict marks on the 2D map and globe; check traffic spacing over a running session before concluding anything about density.
- [ ] Later: direct manual flight controls, telemetry/anomaly UI, climate display, emergency reroute workflow, pilot/manager/admin pages, automated tests and performance measurement.
## 5. Known issues and technical debt

- The dispatcher does not display telemetry or handle `AnomalySuspected` and `PassengerNotice`; `AnomalyCleared` is not emitted.
- Raw terrain source assets are heavy and currently unused. Curated LOD outputs are absent and the LOD loader is not connected to the close-view scene.
- `earth-style.js` is not applied to the active Earth. The overview light follows the camera, and close view changes its direction; there is no stable sun or day/night cycle.
- No build or browser verification was performed during this documentation update.
