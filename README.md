# SKYNET Dispatch

SKYNET Dispatch is a local flight operations simulation. The ASP.NET Core server owns flight state, dispatch workflows, authentication and SQLite data. The browser uses plain HTML, CSS and JavaScript, REST for commands and SignalR for live updates.

## Application

The dispatcher console brings the flight schedule, live traffic, hazards, route proposals and airport information together. Its map has a 2D canvas view and a Three.js globe view. The globe uses locally served Earth and aircraft models; the 2D map remains available as a fallback.

Dispatchers can select flights from the schedule and map. Selecting a flight from a list focuses the globe camera; Reset view returns to the overview. The selected flight's compass compares planned heading, aircraft heading and ground track.

The follow view is wired to the selected flight and live updates. The globe loads the displaced Earth mesh at `models/Trial to program earth surface/earth_dispatcher.glb`; close view adds a procedural terrain patch, airport landmarks and sparse city buildings. The downloaded mountain and cliff models are not in the live scene yet. They need curated, distance-based detail levels before they can be used without loading the full heavy source models. The terrain is for visual relief, not precise real-world elevation. Flight altitude is adjusted by route length and descends toward arrival; a followed aircraft remains visible after landing.

Traffic spreading, separation conflict detection (predicted, active and resolved conflicts), dispatcher hold and release actions, and conflict marks on the 2D map and the globe are present in source. Spreading only biases how simulated flights are generated; it does not guarantee collision-free routes, which is why conflicts are detected and shown. None of this has been verified at runtime or in a browser. Longer-term work includes manual flight operation. The current implementation and open checks are listed in docs/TODO.md.

## Roles and operating rules

The domain supports dispatcher, pilot, manager and admin roles. The dispatcher console is the main implemented operational page; separate pilot, manager and admin pages are not present yet.

- A route proposal does not change the active route until the dispatcher approves it.
- Pilot briefings are read-only after departure.
- Passenger categories, importance and consequences come from existing project data.
- Technical readings are clues for a dispatcher to inspect; the system does not diagnose faults.
- Environment and traffic are simulated.

## Stack

- C# and ASP.NET Core on .NET 8
- SQLite through Entity Framework Core
- SignalR at /hubs/notifications
- BackgroundService and an in-memory FlightStateStore
- Dijkstra, Bellman-Ford and A* route strategies
- Plain HTML, CSS and JavaScript, with local Three.js assets

## Run locally

Install the .NET 8 SDK, restore the solution, then run the server project. It serves the application at http://localhost:5000 and creates and seeds the local database on startup. Demo accounts are defined in DbSeeder.cs. Deleting the local database resets development state.

The bundled Three.js files are under src/SkynetDispatch.Server/wwwroot/js/vendor/three/. Earth and aircraft models are served from the repository models directory at /models.

The current work plan is in docs/TODO.md. The source map and data flow are in PROJECT_STATE.md and docs/ARCHITECTURE.md.
