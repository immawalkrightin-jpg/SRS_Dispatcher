using Microsoft.EntityFrameworkCore;
using SkynetDispatch.Server.Domain;
using SkynetDispatch.Server.Domain.Entities;
using SkynetDispatch.Server.Domain.Enums;
using SkynetDispatch.Server.Hubs;
using SkynetDispatch.Server.Infrastructure.Data;
using SkynetDispatch.Server.Services.Operations;

namespace SkynetDispatch.Server.Services.Simulation;

public class WeatherService(SkynetDbContext db, FlightStateStore store, Notifier notifier, AuditService audit)
{
    public async Task<Hazard> ReportHazardAsync(Hazard hazard)
    {
        db.Hazards.Add(hazard);
        await db.SaveChangesAsync();
        await notifier.ToAll("HazardReported", Views.HazardView(hazard));

        var raised = new List<(HazardAlert Alert, ActivePath Path)>();
        foreach (var path in store.ActivePaths())
        {
            if (!hazard.Crosses(path.Path)) continue;
            var alert = new HazardAlert { HazardId = hazard.HazardId, FlightId = path.FlightId };
            db.HazardAlerts.Add(alert);
            raised.Add((alert, path));
        }
        if (raised.Count > 0) await db.SaveChangesAsync();

        foreach (var (alert, path) in raised)
        {
            var view = Views.AlertView(alert, hazard, path.Callsign);
            await notifier.ToRole(UserRole.Dispatcher, "HazardAlert", view);
            await notifier.ToUser(path.PilotId, "HazardAlert", view);
            await audit.LogAsync(null, path.FlightId, "HazardAlert", $"{hazard.Type} severity {hazard.Severity}");
        }

        await audit.LogAsync(null, null, "HazardReported", $"{hazard.Type} radius {hazard.RadiusKm:0} km, {raised.Count} flight(s) affected");
        return hazard;
    }

    public async Task<Result> ReportManualAsync(SpawnHazardRequest request)
    {
        if (request.Severity is < 1 or > 5) return Result.Fail(400, "Severity must be between 1 and 5");
        if (request.RadiusKm <= 0) return Result.Fail(400, "Radius must be positive");

        var stations = await db.WeatherStations.AsNoTracking().ToListAsync();
        if (stations.Count == 0) return Result.Fail(409, "No weather station is configured");

        var location = new GeoPoint(request.Latitude, request.Longitude);
        var station = stations.OrderBy(s => Geo.Haversine(new GeoPoint(s.Latitude, s.Longitude), location)).First();
        var now = DateTime.UtcNow;
        var hazard = new Hazard
        {
            StationId = station.StationId,
            Type = request.Type,
            Latitude = request.Latitude,
            Longitude = request.Longitude,
            RadiusKm = request.RadiusKm,
            Severity = request.Severity,
            StartTime = now,
            EndTime = now.AddSeconds(request.DurationSec ?? 180)
        };
        await ReportHazardAsync(hazard);
        return Result.Done(Views.HazardView(hazard));
    }

    public async Task<List<object>> ActiveAsync()
    {
        var now = DateTime.UtcNow;
        var hazards = await db.Hazards.AsNoTracking()
            .Where(h => h.EndTime == null || h.EndTime > now)
            .ToListAsync();
        return hazards.Select(Views.HazardView).ToList();
    }
}
