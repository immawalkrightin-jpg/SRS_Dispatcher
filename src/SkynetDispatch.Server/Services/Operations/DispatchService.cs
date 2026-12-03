using Microsoft.EntityFrameworkCore;
using SkynetDispatch.Server.Domain;
using SkynetDispatch.Server.Domain.Entities;
using SkynetDispatch.Server.Domain.Enums;
using SkynetDispatch.Server.Hubs;
using SkynetDispatch.Server.Infrastructure.Data;
using SkynetDispatch.Server.Services.Routing;
using SkynetDispatch.Server.Services.Simulation;

namespace SkynetDispatch.Server.Services.Operations;

public class DispatchService(
    SkynetDbContext db,
    RoutingService routing,
    FlightService flights,
    FlightStateStore store,
    EventGenerator generator,
    PassengerNoticeService notices,
    Notifier notifier,
    AuditService audit)
{
    private Task<Flight?> LoadFlightAsync(int flightId) =>
        db.Flights.Include(f => f.Route).Include(f => f.Passengers).FirstOrDefaultAsync(f => f.FlightId == flightId);

    private Task<RouteProposal?> LoadProposalAsync(int proposalId) =>
        db.RouteProposals.Include(p => p.NewRoute).ThenInclude(r => r.Waypoints)
            .FirstOrDefaultAsync(p => p.ProposalId == proposalId);

    private async Task PushProposalAsync(RouteProposal proposal, int? pilotId)
    {
        var view = Views.ProposalView(proposal);
        await notifier.ToRole(UserRole.Dispatcher, "ProposalUpdated", view);
        await notifier.ToUser(pilotId, "ProposalUpdated", view);
    }

    private static string Impact(IEnumerable<PriorityPassenger> passengers, double delayMin)
    {
        int top = passengers.Select(p => p.ImportanceLevel).DefaultIfEmpty(0).Max();
        if (top >= 4 && delayMin > 30) return "High";
        if ((top >= 2 && delayMin > 60) || delayMin > 120) return "Medium";
        return "Low";
    }

    public async Task<FlightEvent> RaiseEventAsync(FlightEvent flightEvent)
    {
        db.FlightEvents.Add(flightEvent);
        await db.SaveChangesAsync();

        var flight = await db.Flights.AsNoTracking().FirstAsync(f => f.FlightId == flightEvent.FlightId);
        var view = Views.EventView(flightEvent, flight.Callsign);
        await notifier.ToRole(UserRole.Dispatcher, "EventRaised", view);
        await notifier.ToUser(flight.PilotId, "EventRaised", view);
        await audit.LogAsync(null, flight.FlightId, "Event." + flightEvent.Type, $"severity {flightEvent.Severity}");
        return flightEvent;
    }

    public async Task<Result> TriggerEventAsync(TriggerEventRequest request)
    {
        if (request.Severity is < 1 or > 5) return Result.Fail(400, "Severity must be between 1 and 5");
        if (store.View(request.FlightId) == null) return Result.Fail(409, "Flight is not airborne");
        var flight = await db.Flights.AsNoTracking().FirstOrDefaultAsync(f => f.FlightId == request.FlightId);
        if (flight == null) return Result.Fail(404, "Flight not found");

        var created = await RaiseEventAsync(new FlightEvent
        {
            FlightId = request.FlightId,
            Type = request.Type,
            Severity = request.Severity
        });
        return Result.Done(Views.EventView(created, flight.Callsign));
    }

    public async Task<Result> GetOptionsAsync(int eventId, string? algorithm)
    {
        var flightEvent = await db.FlightEvents.FindAsync(eventId);
        if (flightEvent == null) return Result.Fail(404, "Event not found");
        var flight = await LoadFlightAsync(flightEvent.FlightId);
        if (flight == null) return Result.Fail(404, "Flight not found");
        var live = store.View(flight.FlightId);
        if (live == null) return Result.Fail(409, "Flight is not airborne");

        var origin = await db.Airports.FindAsync(flight.Route.OriginAirportId);
        var destination = await db.Airports.FindAsync(flight.Route.DestAirportId);
        if (origin == null || destination == null) return Result.Fail(404, "Airport not found");

        var open = await db.Airports.AsNoTracking().Where(a => a.Status == AirportStatus.Open).ToListAsync();
        var candidates = open
            .Where(a => a.AirportId == destination.AirportId
                        || a.Country == destination.Country
                        || a.Country == origin.Country
                        || a.IsAlternate)
            .OrderBy(a => Geo.Haversine(live.Position, a.Point))
            .Take(5)
            .ToList();
        if (destination.Status == AirportStatus.Open && candidates.All(a => a.AirportId != destination.AirportId))
        {
            candidates.Add(destination);
        }

        var options = new List<object>();
        foreach (var airport in candidates)
        {
            var plan = await routing.PlanAsync(flight, airport, algorithm);
            options.Add(new
            {
                airportId = airport.AirportId,
                code = airport.Code,
                name = airport.Name,
                country = airport.Country,
                isAlternate = airport.IsAlternate,
                crossBorder = airport.Country != destination.Country && airport.Country != origin.Country,
                algorithm = plan.Algorithm,
                distanceKm = Math.Round(plan.Route.DistanceKm),
                estDelayMin = Math.Round(plan.DelayMin, 1),
                estCost = Math.Round(plan.Cost),
                impact = Impact(flight.Passengers, plan.DelayMin)
            });
        }

        var passengers = flight.Passengers.OrderByDescending(p => p.ImportanceLevel).Select(p => new
        {
            name = p.Name,
            category = p.Category.ToString(),
            importanceLevel = p.ImportanceLevel,
            consequenceNote = p.ConsequenceNote
        }).ToList();

        return Result.Done(new
        {
            eventId,
            flightId = flight.FlightId,
            callsign = flight.Callsign,
            type = flightEvent.Type.ToString(),
            severity = flightEvent.Severity,
            passengers,
            options
        });
    }

    public async Task<Result> SendForEventAsync(int eventId, RouteRequest request, User dispatcher)
    {
        var flightEvent = await db.FlightEvents.FindAsync(eventId);
        if (flightEvent == null) return Result.Fail(404, "Event not found");
        return await SendRouteAsync(flightEvent.FlightId, request.AirportId, request.Algorithm, dispatcher, eventId, ProposalKind.EmergencyRoute);
    }

    public async Task<Result> SendRouteAsync(int flightId, int airportId, string? algorithm, User dispatcher, int? eventId, ProposalKind kind)
    {
        var flight = await LoadFlightAsync(flightId);
        if (flight == null) return Result.Fail(404, "Flight not found");
        if (store.View(flightId) == null) return Result.Fail(409, "Flight is not airborne");
        var airport = await db.Airports.FindAsync(airportId);
        if (airport == null) return Result.Fail(404, "Airport not found");
        if (airport.Status != AirportStatus.Open) return Result.Fail(409, "Airport is closed");

        var proposal = await routing.SuggestRouteAsync(flight, airport, eventId, dispatcher.UserId, kind, algorithm);
        if (flight.IsSimulated)
        {
            proposal.Status = ProposalStatus.Pending;
            await db.SaveChangesAsync();
        }
        else
        {
            await flights.AddMessageAsync(flightId, dispatcher,
                $"Route to {airport.Code} proposed ({proposal.AlgorithmLabel}). Please respond.", MessageType.Notification);
        }

        await PushProposalAsync(proposal, flight.PilotId);
        await audit.LogAsync(dispatcher.UserId, flightId, "Proposal.Sent", $"{kind} to {airport.Code}");
        return Result.Done(Views.ProposalView(proposal));
    }

    public async Task<Result> PilotProposeAsync(int flightId, User pilot, RouteRequest request)
    {
        var flight = await LoadFlightAsync(flightId);
        if (flight == null) return Result.Fail(404, "Flight not found");
        if (flight.PilotId != pilot.UserId) return Result.Fail(403, "This flight is not assigned to you");
        if (store.View(flightId) == null) return Result.Fail(409, "Flight is not airborne");
        var airport = await db.Airports.FindAsync(request.AirportId);
        if (airport == null) return Result.Fail(404, "Airport not found");

        var proposal = await routing.SuggestRouteAsync(flight, airport, null, pilot.UserId, ProposalKind.PilotProposal, request.Algorithm);
        proposal.Status = ProposalStatus.Pending;
        await db.SaveChangesAsync();

        await PushProposalAsync(proposal, flight.PilotId);
        await audit.LogAsync(pilot.UserId, flightId, "Proposal.PilotInitiated", $"to {airport.Code}");
        return Result.Done(Views.ProposalView(proposal));
    }

    public async Task<Result> PilotRespondAsync(int proposalId, User pilot, RespondRequest request)
    {
        var proposal = await LoadProposalAsync(proposalId);
        if (proposal == null) return Result.Fail(404, "Proposal not found");
        var flight = await LoadFlightAsync(proposal.FlightId);
        if (flight == null || flight.PilotId != pilot.UserId) return Result.Fail(403, "This flight is not assigned to you");
        if (proposal.Status != ProposalStatus.Sent) return Result.Fail(409, "Proposal is not awaiting a pilot response");

        string action = request.Action.ToLowerInvariant();
        switch (action)
        {
            case "accept":
                proposal.Status = ProposalStatus.Pending;
                await db.SaveChangesAsync();
                await PushProposalAsync(proposal, flight.PilotId);
                await audit.LogAsync(pilot.UserId, flight.FlightId, "Proposal.Accepted", $"#{proposalId}");
                return Result.Done(Views.ProposalView(proposal));

            case "feedback":
                return await flights.AddMessageAsync(flight.FlightId, pilot, request.Message ?? "", MessageType.Feedback);

            case "modify":
            case "propose":
                if (request.AirportId == null) return Result.Fail(400, "airportId is required");
                var airport = await db.Airports.FindAsync(request.AirportId.Value);
                if (airport == null) return Result.Fail(404, "Airport not found");

                proposal.Status = ProposalStatus.Superseded;
                proposal.DecidedBy = pilot.UserId;
                proposal.DecidedAt = DateTime.UtcNow;
                await db.SaveChangesAsync();

                var kind = action == "modify" ? ProposalKind.Modification : ProposalKind.PilotProposal;
                var replacement = await routing.SuggestRouteAsync(flight, airport, proposal.EventId, pilot.UserId, kind, request.Algorithm);
                replacement.Status = ProposalStatus.Pending;
                await db.SaveChangesAsync();

                await PushProposalAsync(proposal, flight.PilotId);
                await PushProposalAsync(replacement, flight.PilotId);
                await audit.LogAsync(pilot.UserId, flight.FlightId, "Proposal." + kind, $"to {airport.Code}");
                return Result.Done(Views.ProposalView(replacement));

            default:
                return Result.Fail(400, "Action must be accept, modify, propose or feedback");
        }
    }

    public async Task<Result> DecideAsync(int proposalId, User dispatcher, DecideRequest request)
    {
        var proposal = await LoadProposalAsync(proposalId);
        if (proposal == null) return Result.Fail(404, "Proposal not found");
        if (proposal.Status != ProposalStatus.Pending) return Result.Fail(409, "Proposal is not pending a decision");
        var flight = await LoadFlightAsync(proposal.FlightId);
        if (flight == null) return Result.Fail(404, "Flight not found");

        proposal.DecidedBy = dispatcher.UserId;
        proposal.DecidedAt = DateTime.UtcNow;

        if (!request.Approve)
        {
            proposal.Status = ProposalStatus.Rejected;
            await db.SaveChangesAsync();
            await flights.AddMessageAsync(flight.FlightId, dispatcher,
                $"Route change rejected: {request.Reason ?? "no reason given"}. Keep the current route.", MessageType.Notification);
            await PushProposalAsync(proposal, flight.PilotId);
            await audit.LogAsync(dispatcher.UserId, flight.FlightId, "Proposal.Rejected", request.Reason);
            return Result.Done(Views.ProposalView(proposal));
        }

        proposal.Status = ProposalStatus.Approved;
        await db.SaveChangesAsync();
        await ApplyAsync(proposal, flight, dispatcher);
        return Result.Done(Views.ProposalView(proposal));
    }

    private async Task ApplyAsync(RouteProposal proposal, Flight flight, User dispatcher)
    {
        bool followed = true;
        if (flight.IsSimulated)
        {
            var violation = generator.TryGenerateNonCompliance(flight, proposal);
            if (violation != null)
            {
                followed = false;
                await RaiseEventAsync(violation);
            }
        }

        flight.Route = proposal.NewRoute;
        flight.Progress = 0;
        if (flight.Status == FlightStatus.Holding) flight.Status = FlightStatus.Airborne;
        proposal.Status = ProposalStatus.Applied;
        await db.SaveChangesAsync();

        store.ApplyRoute(
            flight.FlightId,
            proposal.NewRoute.Waypoints.OrderBy(w => w.Seq).Select(w => new GeoPoint(w.Latitude, w.Longitude)),
            proposal.NewRouteId,
            followed);

        await flights.AddMessageAsync(flight.FlightId, dispatcher, "Route change approved and applied.", MessageType.Notification);
        await PushProposalAsync(proposal, flight.PilotId);
        await notifier.ToAll("FlightUpdated", new { flightId = flight.FlightId, status = flight.Status.ToString() });
        await audit.LogAsync(dispatcher.UserId, flight.FlightId, "Proposal.Applied", $"#{proposal.ProposalId}, followed={followed}");

        if (proposal.EstDelayMin >= 5)
        {
            await notices.GenerateAsync(flight, proposal.EstDelayMin, CauseOf(proposal.Kind));
        }
    }

    private static string CauseOf(ProposalKind kind) => kind switch
    {
        ProposalKind.EmergencyRoute => "an operational event on board",
        ProposalKind.HazardReroute => "weather avoidance",
        _ => "a route adjustment agreed with the crew"
    };

    public async Task<Result> HandleAlertAsync(int flightId, int alertId, User dispatcher, AlertDecisionRequest request)
    {
        var alert = await db.HazardAlerts.Include(a => a.Hazard)
            .FirstOrDefaultAsync(a => a.AlertId == alertId && a.FlightId == flightId);
        if (alert == null) return Result.Fail(404, "Alert not found");
        var flight = await LoadFlightAsync(flightId);
        if (flight == null) return Result.Fail(404, "Flight not found");
        if (store.View(flightId) == null) return Result.Fail(409, "Flight is not airborne");

        string decision = request.Decision.ToLowerInvariant();
        switch (decision)
        {
            case "continue":
                alert.Decision = HazardDecision.Continue;
                if (flight.Status == FlightStatus.Holding)
                {
                    flight.Status = FlightStatus.Airborne;
                    store.SetStatus(flightId, FlightStatus.Airborne);
                }
                break;
            case "hold":
                alert.Decision = HazardDecision.Hold;
                flight.Status = FlightStatus.Holding;
                store.SetStatus(flightId, FlightStatus.Holding);
                break;
            case "reroute":
                alert.Decision = HazardDecision.Reroute;
                break;
            default:
                return Result.Fail(400, "Decision must be continue, hold or reroute");
        }

        alert.Acknowledged = true;
        await db.SaveChangesAsync();

        if (alert.Decision == HazardDecision.Reroute)
        {
            var result = await SendRouteAsync(flightId, flight.Route.DestAirportId, request.Algorithm, dispatcher, null, ProposalKind.HazardReroute);
            if (!result.Ok) return result;
        }
        else
        {
            await flights.AddMessageAsync(flightId, dispatcher,
                $"Hazard {alert.Hazard.Type} (severity {alert.Hazard.Severity}): dispatcher decision is {alert.Decision}.", MessageType.Notification);
        }

        var view = Views.AlertView(alert, alert.Hazard, flight.Callsign);
        await notifier.ToRole(UserRole.Dispatcher, "AlertUpdated", view);
        await notifier.ToUser(flight.PilotId, "AlertUpdated", view);
        await audit.LogAsync(dispatcher.UserId, flightId, "HazardAlert." + alert.Decision, $"alert #{alertId}");
        return Result.Done(view);
    }

    public async Task<Result> ResolveEventAsync(int eventId, User user)
    {
        var flightEvent = await db.FlightEvents.FindAsync(eventId);
        if (flightEvent == null) return Result.Fail(404, "Event not found");
        flightEvent.Status = EventStatus.Resolved;
        await db.SaveChangesAsync();

        await notifier.ToRole(UserRole.Dispatcher, "EventResolved", new { eventId, flightId = flightEvent.FlightId });
        await audit.LogAsync(user.UserId, flightEvent.FlightId, "Event.Resolved", $"#{eventId}");
        return Result.Done(new { eventId });
    }
}
