using Microsoft.EntityFrameworkCore;
using SkynetDispatch.Server.Domain.Entities;
using SkynetDispatch.Server.Domain.Enums;
using SkynetDispatch.Server.Infrastructure.Data;
using SkynetDispatch.Server.Services.Simulation;

namespace SkynetDispatch.Server.Services.Routing;

public record RoutePlan(Route Route, double DelayMin, double Cost, string Algorithm);

public class RoutingService(SkynetDbContext db, FlightStateStore store, IEnumerable<IRoutingStrategy> strategies)
{
    private IRoutingStrategy _strategy = strategies.First(s => s is AStarStrategy);

    public void SetStrategy(IRoutingStrategy strategy) => _strategy = strategy;

    public void SelectStrategy(string? name)
    {
        if (string.IsNullOrWhiteSpace(name)) return;
        var match = strategies.FirstOrDefault(s => s.AlgorithmName.Equals(name, StringComparison.OrdinalIgnoreCase));
        if (match != null) _strategy = match;
    }

    public async Task<RoutePlan> PlanAsync(Flight flight, Airport target, string? algorithm = null)
    {
        SelectStrategy(algorithm);
        var view = store.View(flight.FlightId) ?? throw new InvalidOperationException("Flight is not airborne");
        var now = DateTime.UtcNow;
        var hazards = await db.Hazards.AsNoTracking()
            .Where(h => h.EndTime == null || h.EndTime > now)
            .ToListAsync();

        var from = new Airport
        {
            AirportId = flight.Route.OriginAirportId,
            Code = "POS",
            Latitude = view.Position.Lat,
            Longitude = view.Position.Lon
        };

        var route = _strategy.FindRoute(from, target, hazards);
        route.DestAirportId = target.AirportId;

        double remaining = view.TotalKm * (1 - view.Progress);
        double extraKm = route.DistanceKm - remaining;
        double speedKmh = Math.Max(view.SpeedKts * 1.852, 1);
        return new RoutePlan(
            route,
            Math.Max(0, extraKm / speedKmh * 60),
            Math.Max(0, extraKm * RouteBuilder.CostPerKm),
            _strategy.AlgorithmName);
    }

    public async Task<RouteProposal> SuggestRouteAsync(
        Flight flight,
        Airport target,
        int? eventId,
        int proposedByUserId,
        ProposalKind kind = ProposalKind.EmergencyRoute,
        string? algorithm = null)
    {
        var plan = await PlanAsync(flight, target, algorithm);
        var proposal = new RouteProposal
        {
            FlightId = flight.FlightId,
            EventId = eventId,
            ProposedBy = proposedByUserId,
            Kind = kind,
            NewRoute = plan.Route,
            AlgorithmLabel = plan.Algorithm,
            EstDelayMin = plan.DelayMin,
            EstCost = plan.Cost,
            Status = ProposalStatus.Sent
        };
        db.RouteProposals.Add(proposal);
        await db.SaveChangesAsync();
        return proposal;
    }
}
