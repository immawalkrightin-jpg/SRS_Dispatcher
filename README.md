# SKYNET Dispatch

SKYNET Dispatch is a local flight operations simulation. The ASP.NET Core server owns flight state, dispatch workflows, authentication and SQLite data. The browser uses plain HTML, CSS and JavaScript, REST for commands and SignalR for live updates.

## Application

The dispatcher console brings the flight schedule, live traffic, hazards, route proposals and airport information together. Its map has a 2D canvas view and a Three.js globe view. The globe uses locally served Earth and aircraft models; the 2D map remains available as a fallback.

Dispatchers can select flights from the schedule and map. Selecting a flight from a list focuses the globe camera; Reset view returns to the overview. The selected flight's compass compares planned heading, aircraft heading and ground track.

Dispatchers can select flights from the schedule and map. The globe focuses on a selected flight, and Reset view returns to the overview. The selected flight's compass compares planned heading, aircraft heading and ground track.

The follow view is now wired to the selected flight and live updates. It adds a flight HUD, a follow camera, procedural close-view terrain, generated airport landmarks and sparse scenery over land. The terrain is visual relief, not measured real-world elevation. Buildings are illustrative and should leave most of the landscape open. Flight altitude is adjusted by route length and descends toward arrival; a followed aircraft remains visible after landing. These behaviors are present in source, but browser behavior has not been verified in this documentation update.

Longer-term work includes manual flight operation, traffic separation and on-map conflict alerts. The current implementation and open checks are listed in docs/TODO.md.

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
