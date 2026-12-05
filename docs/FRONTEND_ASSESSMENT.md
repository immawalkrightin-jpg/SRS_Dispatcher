# Frontend Assessment

## Current application

- Plain HTML, CSS and JavaScript under wwwroot. There is no frontend framework or bundler.
- index.html is the login page. dispatcher.html is the implemented operational console.
- The console includes a 2D canvas map, schedule view, airport card, flight and alert panes, and a 2D/3D view switch.
- The 3D view is Three.js in js/globe/globe-view.js. It loads `models/Trial to program earth surface/earth_dispatcher.glb` and `models/boeing_787_dreamliner.glb` through the local `/models` route. The Three.js bundle is present under `js/vendor/three/`.
- map-renderer.js draws the 2D map using world-data.js. The current close-view work leaves the map and compass in place.
- globe-view.js handles the active Earth, aircraft, airport markers, hazards, route rails, selection, focus/reset, follow mode and cleanup. compass-rose.js compares planned heading, nose heading and ground track.

## Follow view and close scenery

dispatcher.html loads the HUD and follow controls. dispatcher.js creates FlightHud and FollowControls, feeds them the selected flight, latest tick, connection state and route/airport information, and sends tick snapshots to the active globe.

globe-view.js owns CloseView. CloseView connects FollowRig, EarthSampler, LandMask, TerrainPatch, AirportProps, LandscapeProps and Atmosphere to the globe lifecycle. It builds its close scene from the current Earth texture, airport coordinates and country geometry.

The active Earth has a displaced mesh and embedded color texture. Its 541 by 271 vertex grid is scaled to a scene radius of 100; `EarthSurface` samples its height for aircraft, rails and scenery. The close view adds a procedural terrain patch on top of the mesh. Airport runways are generated, while an airport model and sparse building sets can be loaded near the followed flight. The scenery uses populated-place points and is intentionally approximate; it is not a surveyed city layout.

## Flight data and altitude

- SimulationWorker broadcasts FlightTick every 50 ms by default.
- Each tick contains id, callsign, lat, lon, heading, plannedHeading, track, groundSpeedKts, altitudeFt, crossTrackKm, progress, status and nonCompliant.
- GET /api/flights/{id} returns ordered route waypoints. GET /api/airports returns airport coordinates and status.
- FlightStateStore now limits peak altitude by route length and ramps climb/descent over a route-dependent fraction. GlobeView further shapes low altitude in follow view so approaches and short flights appear closer to the ground.
- When a followed flight leaves the live tick list as it lands, GlobeView keeps it in the scene at its nearby airport until follow ends.

## Earth and scenery assets

- Active Earth: `models/Trial to program earth surface/earth_dispatcher.glb` (21.5 MB). `GlobeView.loadEarth` selects `EARTH_TERRAIN`, uses its embedded map and bakes the displaced mesh into the 100-unit globe frame. `models/earth.glb` is not the active Earth.
- `gebco_08_rev_elev_5400x2700.jpg` and `world.topo.bathy.200401.3x5400x2700.jpg` are present beside the Earth model. The browser renderer does not load these images directly; it reads the mesh and map in `earth_dispatcher.glb`.
- Active close-view terrain is procedural (`TerrainPatch`). The mountain and cliff GLBs below are present as source assets but are not loaded by the live renderer:
  - `desert_cliffs_terrain_scan.glb` 139.7 MB; `moosstock_mountain_peak_3024_m.glb` 104.3 MB; `peak_cliff_mountain_rock.glb` 99.6 MB.
  - `volcano_terrain__environment.glb` 90.3 MB; `free_mountain.glb` 74.1 MB; `hero_mountain.glb` 59.0 MB; `wethumid_desert_-_terrain.glb` 46.4 MB.
  - `rocky_glacier_-_snowy_landscape_-_terrain.glb` 35.6 MB; `grassy_mountains_with_lakes.glb` 25.0 MB; `snow_mountain_pack_05.glb` 13.2 MB; `mountain_low_poly.glb` 12.8 MB.
  - `terrain_ground1.glb` (8.9 MB) is deliberately excluded by the curation configuration because it is flat ground rather than relief.
- `tools/curate-models/curate-models.mjs` is configured to flatten transforms, drop helpers/duplicates/hidden geometry, and split overlapping terrain alternatives into separate patches. It normalizes each patch, feathers its edges, and writes three variants per kept shape: near, regional and distant. Defaults target 50,000, 6,000 and 600 triangles, with 1024, 512 and 128 pixel textures; materials and UVs are retained.
- `wwwroot/js/globe/scenery-library.js` can load those variants on demand and keeps per-LOD template budgets, but it only loads/caches templates; no active placement code consumes them. It is not imported or initialized by the globe, and `models/curated/manifest.json` plus the curated GLBs are absent. The live close view therefore remains procedural; no terrain-model LOD is active.
- The Earth-specific shader in `wwwroot/js/globe/earth-style.js` is also not imported or applied. The active Earth uses a textured `MeshStandardMaterial`.
- The active `AssetLibrary` uses `airport.glb` (56.8 MB), `buildings.glb` (6.8 MB), `new_york_buildings.glb` (19.5 MB) and `realistic_chicago_buildings.glb` (3.0 MB). They are requested lazily and repeated placements use instancing. Landscape placement is capped at 36 sites and 100 building instances.
- The 787 model is shared by live aircraft. Its displayed size is exaggerated and camera-dependent; `model-scale.js` currently uses 95 times true size in follow view and a 1.5-unit cap in overview. The 747, cyclone scene, and several other downloaded city/airport models are not used by the active globe.

## Current direction

The next terrain task is to use selected mountain and cliff assets as local scenery, not to load every source model onto the globe. Curate them into LOD variants and show the high-detail version only near the followed aircraft; keep the existing Earth mesh and procedural patch as the base/fallback. Preserve open landscape and keep buildings sparse. See `docs/TODO.md` for the current task.

No browser rendering or performance measurement was performed for this assessment.
