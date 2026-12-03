using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using SkynetDispatch.Server.Domain;
using SkynetDispatch.Server.Domain.Entities;
using SkynetDispatch.Server.Domain.Enums;
using SkynetDispatch.Server.Hubs;
using SkynetDispatch.Server.Infrastructure.Data;
using SkynetDispatch.Server.Services.Routing;
using SkynetDispatch.Server.Services.Simulation;

namespace SkynetDispatch.Server.Services.Operations;

public class FlightService(
    SkynetDbContext db,
    FlightStateStore store,
    Notifier notifier,
    AuditService audit,
    IOptions<SimulationOptions> options)
{
    public async Task<Result> CreateAsync(CreateFlightRequest request, int dispatcherId)
    {
        string callsign = request.Callsign.Trim().ToUpperInvariant();
        if (callsign.Length == 0) return Result.Fail(400, "Callsign is required");
        if (await db.Flights.AnyAsync(f => f.Callsign == callsign)) return Result.Fail(409, "Callsign already exists");

        var aircraft = await db.Aircraft.FindAsync(request.AircraftId);
        if (aircraft == null) return Result.Fail(404, "Aircraft not found");
        if (aircraft.Status != AircraftStatus.Available) return Result.Fail(409, "Aircraft is not available");

        if (request.PilotId != null)
        {
            var pilot = await db.Users.FindAsync(request.PilotId.Value);
            if (pilot == null || pilot.Role != UserRole.Pilot) return Result.Fail(400, "Pilot not found");
        }

        Route route;
        if (request.RouteId != null)
        {
            var existing = await db.Routes.FindAsync(request.RouteId.Value);
            if (existing == null) return Result.Fail(404, "Route not found");
            route = existing;
        }
        else
        {
            if (request.OriginAirportId == null || request.DestAirportId == null)
            {
                return Result.Fail(400, "Provide a route or origin and destination airports");
            }
            var origin = await db.Airports.FindAsync(request.OriginAirportId.Value);
            var destination = await db.Airports.FindAsync(request.DestAirportId.Value);
            if (origin == null || destination == null) return Result.Fail(404, "Airport not found");
            if (origin.AirportId == destination.AirportId) return Result.Fail(400, "Origin and destination must differ");
            if (origin.Status != AirportStatus.Open || destination.Status != AirportStatus.Open)
            {
                return Result.Fail(409, "Airport is closed");
            }
            route = RouteBuilder.Direct(origin, destination);
        }

        if (route.DistanceKm > aircraft.RangeKm) return Result.Fail(400, "Route exceeds aircraft range");

        var departure = request.DepartureTime ?? DateTime.UtcNow.AddMinutes(2);
        if (departure < DateTime.UtcNow.AddMinutes(-1)) return Result.Fail(400, "Departure time cannot be in the past");

        var flight = new Flight
        {
            Callsign = callsign,
            AircraftId = aircraft.AircraftId,
            Route = route,
            PilotId = request.PilotId,
            DispatcherId = dispatcherId,
            DepartureTime = departure,
            IsSimulated = request.PilotId == null
        };
        aircraft.Status = AircraftStatus.InUse;
        db.Flights.Add(flight);
        await db.SaveChangesAsync();

        var payload = new { flightId = flight.FlightId, callsign = flight.Callsign };
        await notifier.ToUser(flight.PilotId, "FlightAssigned", payload);
        await notifier.ToRole(UserRole.Dispatcher, "FlightCreated", payload);
        await audit.LogAsync(dispatcherId, flight.FlightId, "Flight.Created", callsign);
        return Result.Done(payload);
    }

    public async Task<Result> SubmitBriefingAsync(int flightId, User pilot, BriefingRequest request)
    {
        var flight = await db.Flights.Include(f => f.Briefing).Include(f => f.Passengers)
            .FirstOrDefaultAsync(f => f.FlightId == flightId);
        if (flight == null) return Result.Fail(404, "Flight not found");
        if (flight.PilotId != pilot.UserId) return Result.Fail(403, "This flight is not assigned to you");
        if (flight.Status != FlightStatus.Scheduled) return Result.Fail(409, "Briefing is read-only after departure");

        var errors = new Dictionary<string, string>();
        if (request.HeadingDeg is < 0 or > 360) errors["headingDeg"] = "Heading must be between 0 and 360";
        if (request.AltitudeFt <= 0) errors["altitudeFt"] = "Altitude must be greater than 0";
        if (request.SpeedKts <= 0) errors["speedKts"] = "Speed must be greater than 0";

        var passengers = new List<PriorityPassenger>();
        for (int i = 0; i < (request.Passengers?.Count ?? 0); i++)
        {
            var p = request.Passengers![i];
            if (string.IsNullOrWhiteSpace(p.Name)) errors[$"passengers[{i}].name"] = "Name is required";
            if (!Enum.TryParse<PassengerCategory>(p.Category, true, out var category) || !Enum.IsDefined(category))
            {
                errors[$"passengers[{i}].category"] = "Category must be Business, VIP or HeadOfState";
            }
            if (p.ImportanceLevel is < 1 or > 5) errors[$"passengers[{i}].importanceLevel"] = "Importance must be between 1 and 5";
            passengers.Add(new PriorityPassenger
            {
                FlightId = flightId,
                Name = p.Name?.Trim() ?? "",
                Category = category,
                ImportanceLevel = p.ImportanceLevel,
                ConsequenceNote = p.ConsequenceNote
            });
        }
        if (errors.Count > 0) return Result.Invalid(errors);

        if (flight.Briefing == null)
        {
            db.Briefings.Add(new Briefing
            {
                FlightId = flightId,
                HeadingDeg = request.HeadingDeg,
                AltitudeFt = request.AltitudeFt,
                SpeedKts = request.SpeedKts,
                Notes = request.Notes,
                SubmittedAt = DateTime.UtcNow
            });
        }
        else
        {
            flight.Briefing.HeadingDeg = request.HeadingDeg;
            flight.Briefing.AltitudeFt = request.AltitudeFt;
            flight.Briefing.SpeedKts = request.SpeedKts;
            flight.Briefing.Notes = request.Notes;
            flight.Briefing.SubmittedAt = DateTime.UtcNow;
        }

        db.PriorityPassengers.RemoveRange(flight.Passengers);
        db.PriorityPassengers.AddRange(passengers);
        await db.SaveChangesAsync();

        await notifier.ToRole(UserRole.Dispatcher, "BriefingSubmitted", new { flightId, callsign = flight.Callsign });
        await audit.LogAsync(pilot.UserId, flightId, "Briefing.Submitted");
        return Result.Done(new { flightId });
    }

    public async Task<Result> DepartAsync(int flightId, User dispatcher)
    {
        var flight = await db.Flights.Include(f => f.Briefing).Include(f => f.Aircraft)
            .FirstOrDefaultAsync(f => f.FlightId == flightId);
        if (flight == null) return Result.Fail(404, "Flight not found");
        if (flight.Status != FlightStatus.Scheduled) return Result.Fail(409, "Flight has already departed");
        if (!flight.IsSimulated && flight.Briefing == null) return Result.Fail(409, "Pre-flight briefing is required before departure");

        flight.Status = FlightStatus.Airborne;
        flight.Aircraft.Status = AircraftStatus.InUse;
        await db.SaveChangesAsync();
        await LoadRuntimeAsync(flightId);

        await notifier.ToAll("FlightUpdated", new { flightId, status = FlightStatus.Airborne.ToString() });
        await audit.LogAsync(dispatcher.UserId, flightId, "Flight.Departed");
        return Result.Done(new { flightId, status = FlightStatus.Airborne.ToString() });
    }

    public async Task LoadRuntimeAsync(int flightId)
    {
        var flight = await db.Flights.AsNoTracking()
            .Include(f => f.Briefing)
            .Include(f => f.Route).ThenInclude(r => r.Waypoints)
            .FirstOrDefaultAsync(f => f.FlightId == flightId);
        if (flight == null) return;

        var runtime = new FlightRuntime
        {
            FlightId = flight.FlightId,
            Callsign = flight.Callsign,
            PilotId = flight.PilotId,
            IsSimulated = flight.IsSimulated,
            RouteId = flight.RouteId,
            Status = flight.Status,
            SpeedKts = Math.Max(100, flight.Briefing?.SpeedKts ?? 450),
            CruiseAltitudeFt = flight.Briefing?.AltitudeFt ?? 35000,
            Quirk = QuirkProfile.Roll(Random.Shared, options.Value.QuirkRate)
        };
        runtime.Initialize(
            flight.Route.Waypoints.OrderBy(w => w.Seq).Select(w => new GeoPoint(w.Latitude, w.Longitude)),
            flight.Progress);
        store.Set(runtime);
    }

    public async Task ScheduleSimulatedAsync(Flight flight)
    {
        flight.Status = FlightStatus.Scheduled;
        flight.Aircraft.Status = AircraftStatus.InUse;
        db.Flights.Add(flight);
        await db.SaveChangesAsync();
        await notifier.ToAll("FlightCreated", new { flightId = flight.FlightId, callsign = flight.Callsign });
    }

    public async Task<int> DepartDueAsync()
    {
        var now = DateTime.UtcNow;
        var due = await db.Flights.Include(f => f.Aircraft)
            .Where(f => f.Status == FlightStatus.Scheduled
                        && f.DepartureTime <= now
                        && (f.IsSimulated || db.Briefings.Any(b => b.FlightId == f.FlightId)))
            .ToListAsync();
        if (due.Count == 0) return 0;

        foreach (var flight in due)
        {
            flight.Status = FlightStatus.Airborne;
            flight.Aircraft.Status = AircraftStatus.InUse;
        }
        await db.SaveChangesAsync();

        foreach (var flight in due)
        {
            await LoadRuntimeAsync(flight.FlightId);
            await notifier.ToAll("FlightUpdated", new { flightId = flight.FlightId, status = FlightStatus.Airborne.ToString() });
            await audit.LogAsync(null, flight.FlightId, "Flight.Departed", "scheduled departure");
        }
        return due.Count;
    }

    public async Task LandAsync(int flightId)
    {
        var flight = await db.Flights.Include(f => f.Aircraft).FirstOrDefaultAsync(f => f.FlightId == flightId);
        if (flight == null) return;

        flight.Status = FlightStatus.Landed;
        flight.Progress = 1;
        flight.Aircraft.Status = AircraftStatus.Available;
        await db.SaveChangesAsync();

        await notifier.ToAll("FlightLanded", new { flightId, callsign = flight.Callsign });
        await audit.LogAsync(null, flightId, "Flight.Landed");
    }

    public async Task<Result> AddMessageAsync(int flightId, User sender, string content, MessageType type)
    {
        if (string.IsNullOrWhiteSpace(content)) return Result.Fail(400, "Message content is required");
        var flight = await db.Flights.AsNoTracking().FirstOrDefaultAsync(f => f.FlightId == flightId);
        if (flight == null) return Result.Fail(404, "Flight not found");
        if (sender.Role == UserRole.Pilot && flight.PilotId != sender.UserId) return Result.Fail(403, "This flight is not assigned to you");

        int? receiver = sender.Role == UserRole.Pilot ? flight.DispatcherId : flight.PilotId;
        var message = new Message
        {
            FlightId = flightId,
            SenderId = sender.UserId,
            ReceiverId = receiver,
            Type = type,
            Content = content.Trim()
        };
        db.Messages.Add(message);
        await db.SaveChangesAsync();

        var view = Views.MessageView(message, sender.FullName);
        await notifier.ToUser(sender.UserId, "Message", view);
        if (receiver != sender.UserId) await notifier.ToUser(receiver, "Message", view);
        return Result.Done(view);
    }

    public async Task<object> ListAsync(User viewer, bool includeLanded)
    {
        var query = db.Flights.AsNoTracking().AsQueryable();
        if (viewer.Role == UserRole.Pilot) query = query.Where(f => f.PilotId == viewer.UserId);
        if (!includeLanded) query = query.Where(f => f.Status != FlightStatus.Landed);

        return await query
            .OrderByDescending(f => f.FlightId)
            .Take(300)
            .Select(f => new
            {
                f.FlightId,
                f.Callsign,
                f.Status,
                f.IsSimulated,
                f.PilotId,
                f.DispatcherId,
                Origin = f.Route.OriginAirport.Code,
                Destination = f.Route.DestAirport.Code,
                Aircraft = f.Aircraft.Registration,
                f.DepartureTime
            })
            .ToListAsync();
    }

    public async Task<Result> GetDetailAsync(int flightId, User viewer)
    {
        var flight = await db.Flights.AsNoTracking()
            .Include(f => f.Aircraft)
            .Include(f => f.Pilot)
            .Include(f => f.Briefing)
            .Include(f => f.Passengers)
            .Include(f => f.Route).ThenInclude(r => r.Waypoints)
            .Include(f => f.Route).ThenInclude(r => r.OriginAirport)
            .Include(f => f.Route).ThenInclude(r => r.DestAirport)
            .FirstOrDefaultAsync(f => f.FlightId == flightId);
        if (flight == null) return Result.Fail(404, "Flight not found");
        if (viewer.Role == UserRole.Pilot && flight.PilotId != viewer.UserId) return Result.Fail(403, "This flight is not assigned to you");

        var alerts = await db.HazardAlerts.AsNoTracking().Include(a => a.Hazard)
            .Where(a => a.FlightId == flightId).OrderByDescending(a => a.RaisedAt).Take(20).ToListAsync();
        var events = await db.FlightEvents.AsNoTracking()
            .Where(e => e.FlightId == flightId).OrderByDescending(e => e.OccurredAt).Take(20).ToListAsync();
        var proposals = await db.RouteProposals.AsNoTracking()
            .Include(p => p.NewRoute).ThenInclude(r => r.Waypoints)
            .Where(p => p.FlightId == flightId).OrderByDescending(p => p.CreatedAt).Take(20).ToListAsync();
        var messages = await db.Messages.AsNoTracking()
            .Where(m => m.FlightId == flightId).OrderBy(m => m.SentAt).Take(200).ToListAsync();

        var senderIds = messages.Select(m => m.SenderId).Distinct().ToList();
        var names = await db.Users.AsNoTracking().Where(u => senderIds.Contains(u.UserId))
            .ToDictionaryAsync(u => u.UserId, u => u.FullName);

        var notices = await db.ActivityLogs.AsNoTracking()
            .Where(l => l.FlightId == flightId && l.Action == "PassengerNotice")
            .OrderBy(l => l.LoggedAt)
            .ToListAsync();

        var live = store.View(flightId);
        return Result.Done(new
        {
            flight = new
            {
                flightId = flight.FlightId,
                callsign = flight.Callsign,
                status = (live?.Status ?? flight.Status).ToString(),
                isSimulated = flight.IsSimulated,
                aircraft = $"{flight.Aircraft.Registration} {flight.Aircraft.Model}",
                pilot = flight.Pilot?.FullName,
                pilotId = flight.PilotId,
                dispatcherId = flight.DispatcherId,
                origin = flight.Route.OriginAirport.Code,
                destination = flight.Route.DestAirport.Code,
                departureTime = flight.DepartureTime,
                progress = Math.Round(live?.Progress ?? flight.Progress, 4),
                nonCompliant = live?.NonCompliant ?? false,
                speedKts = live?.SpeedKts,
                heading = live?.Heading,
                plannedHeading = live?.PlannedHeading,
                track = live?.Track,
                groundSpeedKts = live?.GroundSpeedKts,
                altitudeFt = live?.AltitudeFt,
                crossTrackKm = live?.CrossTrackKm
            },
            route = flight.Route.Waypoints.OrderBy(w => w.Seq).Select(w => new { lat = w.Latitude, lon = w.Longitude }).ToList(),
            briefing = flight.Briefing == null ? null : new
            {
                headingDeg = flight.Briefing.HeadingDeg,
                altitudeFt = flight.Briefing.AltitudeFt,
                speedKts = flight.Briefing.SpeedKts,
                notes = flight.Briefing.Notes,
                submittedAt = flight.Briefing.SubmittedAt
            },
            passengers = flight.Passengers.OrderByDescending(p => p.ImportanceLevel).Select(p => new
            {
                name = p.Name,
                category = p.Category.ToString(),
                importanceLevel = p.ImportanceLevel,
                consequenceNote = p.ConsequenceNote
            }).ToList(),
            alerts = alerts.Select(a => Views.AlertView(a, a.Hazard, flight.Callsign)).ToList(),
            events = events.Select(e => Views.EventView(e, flight.Callsign)).ToList(),
            proposals = proposals.Select(Views.ProposalView).ToList(),
            messages = messages.Select(m => Views.MessageView(m, names.GetValueOrDefault(m.SenderId, "Unknown"))).ToList(),
            passengerNotices = notices.Select(l => JsonSerializer.Deserialize<JsonElement>(l.Details ?? "{}")).ToList()
        });
    }
}
