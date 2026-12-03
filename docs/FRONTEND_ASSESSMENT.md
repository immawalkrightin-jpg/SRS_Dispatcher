# Frontend Assessment

## Current application

- Plain HTML, CSS and JavaScript under wwwroot. No frontend framework or bundler.
- index.html is the login page. dispatcher.html is the implemented operational console.
- The console includes a 2D canvas map, schedule view, airport card, flight and alert panes, and a 2D/3D view switch.
- The 3D view is Three.js in js/globe/globe-view.js. It loads models/earth.glb and models/boeing_787_dreamliner.glb through the local /models route. The Three.js bundle is present under js/vendor/three/.
- map-renderer.js draws the 2D map using world-data.js. Keep this map as it is during the current globe integration work.
- globe-view.js handles the active Earth, aircraft, airport-marker and hazard layers, route rails, selection, focus/reset and cleanup. compass-rose.js compares planned heading, nose heading and ground track.
- Selecting a flight from a list focuses the globe on it. Reset view returns to the overview. Picking an aircraft directly on the globe preserves the camera framing. These are source behaviors; browser behavior remains unverified.

## Integration drafts

dispatcher.html now loads hud.css and flight-hud.js, contains a HUD element and has a hidden Follow flight button. dispatcher.js does not yet instantiate the HUD or handle that button.

The source also contains FollowRig, TerrainPatch, EarthSampler, noise helpers, AirportProps and Atmosphere. globe-view.js does not import or create these classes yet, so they do not affect the running globe. The terrain patch combines procedural noise with a land/water mask sampled from the current Earth image; it is not a measured elevation model. That is sufficient for the current visual goal.

## Flight data and altitude

- SimulationWorker broadcasts FlightTick every 50 ms.
- A tick contains id, callsign, lat, lon, heading, plannedHeading, track, groundSpeedKts, altitudeFt, crossTrackKm, progress, status and nonCompliant.
- GET /api/flights/{id} returns ordered route waypoints. GET /api/airports returns airport coordinates and status.
- FlightRuntime.AltitudeFt climbs and descends over the first and last 12% of route progress. The ramp is based on route fraction rather than route distance, so short-route behavior needs review as part of the integration.

## Assets and scenery

- earth.glb is the Earth currently loaded by the globe. Browser memory use has not been measured here.
- boeing_787_dreamliner.glb is the shared aircraft model.
- The 747 and cyclone models are not used in the live fleet.
- The current models directory contains no alternate Earth model or elevation dataset.
- The airport-prop module creates generic runways and buildings from airport coordinates. They are visual placeholders, not surveyed airport layouts or imported airport models.

For the close-up view, place airport props at airport coordinates and any broader landscape props within country/land areas. Keep most of the landscape open, with sparse buildings that do not cover most of the view. Real-world elevation accuracy is not a requirement.

## Current direction

Connect the HUD, follow camera, procedural terrain, atmosphere and airport props to the existing live dispatcher and globe. Keep the current map, compass and ordinary globe view intact. Ensure arrivals descend near the airport and short trips stay low enough to show the local area. Direct manual flight commands, traffic conflict avoidance and glowing conflict effects are later work. See docs/TODO.md.

No build or browser check was performed during this source review.