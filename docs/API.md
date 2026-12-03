# API Reference

This file describes routes and events present in source. All routes except login and session takeover require the `X-Session` header. Enum values are serialized as strings. Errors use an object with an `error` field.

## Authentication

- `POST /api/auth/login` - username and password; returns conflict if the user already has an active session.
- `POST /api/auth/session/takeover` - username and password; ends the previous session.
- `POST /api/auth/logout`
- `GET /api/auth/me`

## Flights

Pilots see their assigned flights unless noted.

- `GET /api/flights?all=false` - list flights.
- `GET /api/flights/{id}` - detail including flight, route waypoints, briefing, passengers, alerts, events, proposals, messages and passenger notices. Airborne detail includes live heading, planned heading, track, speed, altitude and cross-track error.
- `POST /api/flights` - dispatcher creates a flight. Body includes callsign, aircraft ID and optional route/origin/destination/pilot/departure time.
- `POST /api/flights/{id}/depart` - dispatcher immediate-departure override; piloted flights still require a briefing.
- `POST /api/flights/{id}/briefing` - pilot submits heading, altitude, speed, optional notes and passengers. Read-only after departure.
- `POST /api/flights/{id}/messages` - dispatcher or pilot sends a notification or feedback message.
- `POST /api/flights/{id}/propose` - pilot proposes an airport and optional routing algorithm.
- `POST /api/flights/{id}/alerts/{alertId}/respond` - dispatcher chooses continue, hold or reroute.

## Route negotiation

- `GET /api/events/{id}/options?algorithm=` - dispatcher gets event-specific alternate options with delay, cost and passenger impact.
- `POST /api/events/{id}/send` - dispatcher sends an emergency route proposal.
- `POST /api/events/{id}/resolve` - dispatcher resolves an event.
- `POST /api/proposals/{id}/respond` - pilot accepts, modifies, proposes or sends feedback.
- `POST /api/proposals/{id}/decide` - dispatcher approves or rejects. Approval is required to apply the route.

Algorithms: `ShortestPath`, `BellmanFord`, `AStar`.

## Reference data and reports

- `GET /api/hazards`, `GET /api/airports` - any signed-in role.
- `GET /api/aircraft`, `GET /api/pilots`, `GET /api/coworkers` - dispatcher.
- `GET /api/reports/summary?from=&to=&dispatcherId=&flightId=` - manager or admin.
- Admin-only CRUD: `/api/admin/users`, `/api/admin/airports`, `/api/admin/aircraft`; collections support GET/POST and `/{id}` supports PUT/DELETE.

## Simulation controls

Dispatcher or admin only:

- `POST /api/simulation/hazard` - type, latitude, longitude, radius, severity and optional duration.
- `POST /api/simulation/event` - flight ID, type and optional severity.

## Climate and telemetry

- `GET /api/climate/grid?step=5` - any signed-in role. Returns simulated latitude/longitude samples for temperature, pressure and east/north wind. Step is clamped to 2-15 degrees.
- `GET /api/climate/sample?lat=&lon=` - any signed-in role. Returns simulated temperature, pressure, wind speed and wind-from direction.
- `GET /api/flights/{id}/telemetry` - dispatcher or admin. Returns component readings with value, unit, limits and out-of-range flag. Returns 404 when the flight has no runtime state.
- `GET /api/telemetry/suspects` - dispatcher or admin. Returns active flights whose readings currently exceed the anomaly threshold.

## SignalR

Connect to `/hubs/notifications` using the SignalR JSON protocol. Pass the session token as `access_token`. Role/user audiences and `FlightTick` fields are described in `ARCHITECTURE.md`.

Dispatcher-only payloads:

- `AnomalySuspected`: `flightId`, `callsign`, `score`, `at`.
- `PassengerNotice`: `flightId`, `callsign`, `passenger`, `category`, `importance`, `kind`, `delayMin`, `cause`, `text`, `issuedAt`.

There is no `AnomalyCleared` event yet. The dispatcher page does not currently handle `AnomalySuspected` or `PassengerNotice`.
