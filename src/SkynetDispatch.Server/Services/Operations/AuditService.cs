using Microsoft.EntityFrameworkCore;
using SkynetDispatch.Server.Domain.Entities;
using SkynetDispatch.Server.Domain.Enums;
using SkynetDispatch.Server.Infrastructure.Data;

namespace SkynetDispatch.Server.Services.Operations;

public class AuditService(SkynetDbContext db)
{
    public async Task LogAsync(int? userId, int? flightId, string action, string? details = null)
    {
        db.ActivityLogs.Add(new ActivityLog
        {
            UserId = userId,
            FlightId = flightId,
            Action = action,
            Details = details,
            LoggedAt = DateTime.UtcNow
        });
        await db.SaveChangesAsync();
    }

    public async Task<object> SummaryAsync(DateTime? from, DateTime? to, int? dispatcherId, int? flightId)
    {
        var query = db.Flights.AsNoTracking().AsQueryable();
        if (from != null) query = query.Where(f => f.DepartureTime >= from);
        if (to != null) query = query.Where(f => f.DepartureTime <= to);
        if (dispatcherId != null) query = query.Where(f => f.DispatcherId == dispatcherId);
        if (flightId != null) query = query.Where(f => f.FlightId == flightId);

        var flights = await query
            .OrderByDescending(f => f.FlightId)
            .Take(1000)
            .Select(f => new
            {
                f.FlightId,
                f.Callsign,
                f.Status,
                f.DispatcherId,
                f.DepartureTime,
                f.IsSimulated,
                Origin = f.Route.OriginAirport.Code,
                Destination = f.Route.DestAirport.Code
            })
            .ToListAsync();

        var ids = flights.Select(f => f.FlightId).ToList();

        var applied = await db.RouteProposals.AsNoTracking()
            .Where(p => ids.Contains(p.FlightId) && p.Status == ProposalStatus.Applied)
            .Select(p => new { p.FlightId, p.EstDelayMin, p.EstCost })
            .ToListAsync();

        var events = await db.FlightEvents.AsNoTracking()
            .Where(e => ids.Contains(e.FlightId))
            .Select(e => new { e.FlightId, e.Type })
            .ToListAsync();

        var alerts = await db.HazardAlerts.AsNoTracking()
            .Where(a => ids.Contains(a.FlightId))
            .Select(a => a.FlightId)
            .ToListAsync();

        var rows = flights.Select(f => new
        {
            flightId = f.FlightId,
            callsign = f.Callsign,
            status = f.Status.ToString(),
            dispatcherId = f.DispatcherId,
            departureTime = f.DepartureTime,
            simulated = f.IsSimulated,
            origin = f.Origin,
            destination = f.Destination,
            delayMin = Math.Round(applied.Where(a => a.FlightId == f.FlightId).Sum(a => a.EstDelayMin), 1),
            cost = Math.Round(applied.Where(a => a.FlightId == f.FlightId).Sum(a => a.EstCost)),
            nonCompliance = events.Count(e => e.FlightId == f.FlightId && e.Type == EventType.PilotNonCompliance),
            events = events.Count(e => e.FlightId == f.FlightId && e.Type != EventType.PilotNonCompliance),
            hazardAlerts = alerts.Count(a => a == f.FlightId)
        }).ToList();

        return new
        {
            totals = new
            {
                flights = rows.Count,
                delayMin = Math.Round(rows.Sum(r => r.delayMin), 1),
                cost = rows.Sum(r => r.cost),
                nonCompliance = rows.Sum(r => r.nonCompliance),
                events = rows.Sum(r => r.events),
                hazardAlerts = rows.Sum(r => r.hazardAlerts)
            },
            rows
        };
    }
}
