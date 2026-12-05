using System.Diagnostics;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using SkynetDispatch.Server.Domain.Entities;
using SkynetDispatch.Server.Domain.Enums;
using SkynetDispatch.Server.Hubs;
using SkynetDispatch.Server.Infrastructure.Data;
using SkynetDispatch.Server.Services.Operations;

namespace SkynetDispatch.Server.Services.Simulation;

public class SimulationWorker(
    IServiceScopeFactory scopes,
    FlightStateStore store,
    EventGenerator generator,
    ClimateField climate,
    FaultInjector faults,
    TelemetryService telemetry,
    ConflictMonitor conflicts,
    Notifier notifier,
    IOptions<SimulationOptions> options,
    ILogger<SimulationWorker> logger) : BackgroundService
{
    private readonly SimulationOptions _options = options.Value;
    private HashSet<int> _knownHazards = new();

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await GuardedAsync(RestoreAsync);

        var clock = Stopwatch.StartNew();
        double last = 0, secondAccumulator = 0, persistAccumulator = 0;
        using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(Math.Max(10, _options.TickIntervalMs)));

        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            double now = clock.Elapsed.TotalSeconds;
            double delta = now - last;
            last = now;

            var landed = store.Advance(delta, _options.TimeScale, climate);
            await notifier.ToAll("FlightTick", store.Snapshot());
            if (landed.Count > 0) await GuardedAsync(() => LandAsync(landed));

            secondAccumulator += delta;
            if (secondAccumulator >= 1)
            {
                secondAccumulator = 0;
                await GuardedAsync(PerSecondAsync);
            }

            persistAccumulator += delta;
            if (persistAccumulator >= _options.PersistIntervalSec)
            {
                persistAccumulator = 0;
                await GuardedAsync(PersistAsync);
            }
        }
    }

    private async Task GuardedAsync(Func<Task> step)
    {
        try
        {
            await step();
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            logger.LogError(ex, "Simulation step failed");
        }
    }

    private async Task RestoreAsync()
    {
        using var scope = scopes.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<SkynetDbContext>();
        var flights = scope.ServiceProvider.GetRequiredService<FlightService>();
        var ids = await db.Flights.AsNoTracking()
            .Where(f => f.Status == FlightStatus.Airborne || f.Status == FlightStatus.Holding)
            .Select(f => f.FlightId)
            .ToListAsync();
        foreach (var id in ids) await flights.LoadRuntimeAsync(id);
    }

    private async Task LandAsync(List<int> flightIds)
    {
        using var scope = scopes.CreateScope();
        var flights = scope.ServiceProvider.GetRequiredService<FlightService>();
        foreach (var id in flightIds)
        {
            await flights.LandAsync(id);
            store.Remove(id);
        }
    }

    private async Task PersistAsync()
    {
        var dirty = store.TakeDirty();
        if (dirty.Count == 0) return;

        using var scope = scopes.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<SkynetDbContext>();
        var ids = dirty.Select(d => d.FlightId).ToList();
        var flights = await db.Flights.Where(f => ids.Contains(f.FlightId)).ToListAsync();
        foreach (var flight in flights)
        {
            if (flight.Status == FlightStatus.Landed) continue;
            var state = dirty.First(d => d.FlightId == flight.FlightId);
            if (state.Status == FlightStatus.Landed) continue;
            flight.Progress = state.Progress;
            flight.Status = state.Status;
        }
        await db.SaveChangesAsync();
    }

    private async Task PerSecondAsync()
    {
        using var scope = scopes.CreateScope();
        var sp = scope.ServiceProvider;
        var db = sp.GetRequiredService<SkynetDbContext>();
        var now = DateTime.UtcNow;

        var active = await db.Hazards.AsNoTracking()
            .Where(h => h.EndTime == null || h.EndTime > now)
            .Select(h => h.HazardId)
            .ToListAsync();
        foreach (var expired in _knownHazards.Except(active))
        {
            await notifier.ToAll("HazardExpired", new { hazardId = expired });
        }
        _knownHazards = active.ToHashSet();

        await sp.GetRequiredService<FlightService>().DepartDueAsync();
        await SpawnAsync(sp, db);

        if (Random.Shared.NextDouble() < _options.HazardRate)
        {
            var stations = await db.WeatherStations.AsNoTracking().ToListAsync();
            if (stations.Count > 0)
            {
                var weather = sp.GetRequiredService<WeatherService>();
                await weather.ReportHazardAsync(generator.GenerateHazard(stations, store.RandomAheadPoint(Random.Shared)));
            }
        }

        var injected = faults.TryStart();
        if (injected != null)
        {
            await sp.GetRequiredService<AuditService>().LogAsync(null, injected.Flight.FlightId, "Fault.Injected",
                $"{injected.Scenario.Kind}, side {injected.Scenario.Side}, transient={injected.Scenario.Transient}");
        }

        var dispatch = sp.GetRequiredService<DispatchService>();
        foreach (var escalatedId in store.AdvanceFaults(1.0))
        {
            await dispatch.RaiseEventAsync(new FlightEvent { FlightId = escalatedId, Type = EventType.TechnicalFault, Severity = 4 });
        }

        foreach (var view in store.ActiveViews())
        {
            double score = telemetry.Score(view);
            if (!store.UpdateAnomaly(view.FlightId, score >= _options.AnomalyThreshold)) continue;
            await notifier.ToRole(UserRole.Dispatcher, "AnomalySuspected", new
            {
                flightId = view.FlightId,
                callsign = view.Callsign,
                score = Math.Round(score, 2),
                at = DateTime.UtcNow
            });
        }

        var audit = sp.GetRequiredService<AuditService>();
        foreach (var change in await conflicts.EvaluateAsync())
        {
            await audit.LogAsync(null, change.FlightId, "Conflict." + change.Kind, change.Message);
        }

        var ids = store.ActiveIds();
        if (ids.Count == 0) return;

        var withOpenEvent = await db.FlightEvents.AsNoTracking()
            .Where(e => e.Status == EventStatus.Open && ids.Contains(e.FlightId))
            .Select(e => e.FlightId)
            .ToListAsync();
        var candidates = await db.Flights.AsNoTracking()
            .Where(f => ids.Contains(f.FlightId) && f.Status == FlightStatus.Airborne && !withOpenEvent.Contains(f.FlightId))
            .ToListAsync();

        var generated = generator.TryGenerateEvent(candidates);
        if (generated != null)
        {
            await sp.GetRequiredService<DispatchService>().RaiseEventAsync(generated);
        }
    }

    private async Task SpawnAsync(IServiceProvider sp, SkynetDbContext db)
    {
        int scheduled = await db.Flights.CountAsync(f => f.IsSimulated && f.Status == FlightStatus.Scheduled);
        int missing = _options.SimulatedFlightTarget - store.CountSimulated() - scheduled;
        if (missing <= 0) return;

        var dispatcher = await db.Users.AsNoTracking()
            .Where(u => u.Role == UserRole.Dispatcher)
            .OrderBy(u => u.UserId)
            .FirstOrDefaultAsync();
        if (dispatcher == null) return;

        var airports = await db.Airports.AsNoTracking().Where(a => a.Status == AirportStatus.Open).ToListAsync();
        var aircraft = await db.Aircraft.Where(a => a.Status == AircraftStatus.Available).ToListAsync();
        if (airports.Count < 2 || aircraft.Count == 0) return;

        var flights = sp.GetRequiredService<FlightService>();

        // What already occupies corridors, airports, flight levels and departure slots (see TrafficPlanner).
        var load = new TrafficLoad();
        var live = await db.Flights.AsNoTracking()
            .Where(f => f.Status == FlightStatus.Scheduled || f.Status == FlightStatus.Airborne || f.Status == FlightStatus.Holding)
            .Select(f => new
            {
                f.Route.OriginAirportId,
                f.Route.DestAirportId,
                OriginLat = f.Route.OriginAirport.Latitude,
                OriginLon = f.Route.OriginAirport.Longitude,
                DestLat = f.Route.DestAirport.Latitude,
                DestLon = f.Route.DestAirport.Longitude,
                f.DepartureTime,
                Altitude = f.Briefing != null ? (double)f.Briefing.AltitudeFt : 0.0
            })
            .ToListAsync();
        foreach (var leg in live)
        {
            load.Add(new PlannedLeg(leg.OriginAirportId, leg.DestAirportId,
                new Domain.GeoPoint(leg.OriginLat, leg.OriginLon), new Domain.GeoPoint(leg.DestLat, leg.DestLon),
                (int)leg.Altitude, leg.DepartureTime));
        }

        int toSpawn = Math.Min(missing, _options.SpawnPerSecond);
        for (int i = 0; i < toSpawn; i++)
        {
            var flight = generator.GenerateFlight(airports, aircraft, dispatcher.UserId, load);
            if (await db.Flights.AnyAsync(f => f.Callsign == flight.Callsign)) continue;
            aircraft.Remove(flight.Aircraft);
            await flights.ScheduleSimulatedAsync(flight);
        }
    }
}
