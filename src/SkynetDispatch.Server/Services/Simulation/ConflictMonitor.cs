using Microsoft.Extensions.Options;
using SkynetDispatch.Server.Domain;
using SkynetDispatch.Server.Domain.Enums;
using SkynetDispatch.Server.Hubs;
using SkynetDispatch.Server.Services.Operations;

namespace SkynetDispatch.Server.Services.Simulation;

public enum ConflictState { Predicted, Active, Resolved }

public class Conflict
{
    public int Id { get; init; }
    public int FlightA { get; init; }
    public int FlightB { get; init; }
    public string CallsignA { get; init; } = "";
    public string CallsignB { get; init; } = "";
    public ConflictState State { get; set; }
    public DateTime DetectedAt { get; init; }
    public DateTime? ResolvedAt { get; set; }
    public double MinHorizontalKm { get; set; }
    public double MinVerticalFt { get; set; }
    public double TimeToLossSec { get; set; }
    public GeoPoint Location { get; set; }
    public List<GeoPoint> PathA { get; set; } = new();
    public List<GeoPoint> PathB { get; set; } = new();
    public int? HeldFlightId { get; set; }
    public string Recommendation { get; set; } = "";
    public string? Resolution { get; set; }
    public int Quiet { get; set; }
}

/// <summary>Something the worker should write to the audit log.</summary>
public record ConflictEvent(string Kind, int? FlightId, string Message);

/// <summary>
/// Predicts loss of separation between active flights and tracks each conflict from first detection to
/// resolution. Every aircraft is projected ahead along its approved route (or along its ground track when it
/// is off route), and each pair is tested at the projected samples and at points interpolated between them.
/// A pair conflicts when horizontal distance is under HorizontalSeparationKm AND the altitude difference is
/// under VerticalSeparationFt at the same instant.
///
/// The only automatic action is an explicit hold: the aircraft that would reach the crossing later is stopped
/// (status Holding, logged, announced to dispatchers) with its approved route untouched, and it resumes on
/// that route as soon as a resumed projection no longer loses separation. Dispatchers can also hold or
/// resume a flight themselves. Opposing traffic on the same track is not auto-held because stopping one
/// aircraft in the other's path does not clear it; those conflicts carry a reroute recommendation instead.
/// </summary>
public class ConflictMonitor(FlightStateStore store, Notifier notifier, IOptions<SimulationOptions> options)
{
    private const int SubSteps = 6;
    private const int KeepResolved = 20;

    private readonly object _gate = new();
    private readonly SimulationOptions _options = options.Value;
    private readonly Dictionary<(int, int), Conflict> _open = new();
    private readonly List<Conflict> _resolved = new();
    private int _nextId = 1;
    private bool _wasBroadcasting;

    private record Hit(bool Loss, double TimeSec, double HorizontalKm, double VerticalFt, GeoPoint At, int Step);

    public async Task<List<ConflictEvent>> EvaluateAsync()
    {
        var events = new List<ConflictEvent>();
        var statusChanges = new List<(int FlightId, string Status)>();
        bool changed;
        bool open;
        var forecasts = store.Forecast(_options.ConflictLookaheadSec, _options.ConflictStepSec);

        lock (_gate)
        {
            var byId = forecasts.ToDictionary(f => f.FlightId);
            changed = ReleaseHolds(forecasts, events, statusChanges);

            // A route approval or event response can end a hold outside this class; forget it so the conflict can be held again.
            foreach (var conflict in _open.Values.Where(c => c.HeldFlightId != null && !HoldInForce(c))) conflict.HeldFlightId = null;

            var seen = new HashSet<(int, int)>();
            for (int i = 0; i < forecasts.Count; i++)
            {
                for (int j = i + 1; j < forecasts.Count; j++)
                {
                    var a = forecasts[i].FlightId < forecasts[j].FlightId ? forecasts[i] : forecasts[j];
                    var b = ReferenceEquals(a, forecasts[i]) ? forecasts[j] : forecasts[i];
                    var hit = Analyse(a.Points, a.Altitudes, b.Points, b.Altitudes);
                    if (!hit.Loss) continue;
                    var key = (a.FlightId, b.FlightId);
                    seen.Add(key);
                    changed |= Track(key, a, b, hit, events);
                }
            }

            changed |= CloseStale(seen, byId, events);
            changed |= ApplyAutoHolds(byId, events, statusChanges);
            open = _open.Count > 0;
        }

        foreach (var change in statusChanges)
        {
            await notifier.ToAll("FlightUpdated", new { flightId = change.FlightId, status = change.Status });
        }
        if (changed || open || _wasBroadcasting) await PublishAsync();
        _wasBroadcasting = open;
        return events;
    }

    /// <summary>
    /// Conflict detail (positions, projected paths, recommendations) goes only to dispatchers and admins. Other roles
    /// still see a held flight's status change through the ordinary FlightUpdated message.
    /// </summary>
    private Task PublishAsync() => notifier.ToRoles("ConflictsChanged", Snapshot(), UserRole.Dispatcher, UserRole.Admin);

    public object Snapshot()
    {
        lock (_gate)
        {
            return new
            {
                at = DateTime.UtcNow,
                thresholds = new
                {
                    horizontalKm = _options.HorizontalSeparationKm,
                    verticalFt = _options.VerticalSeparationFt,
                    lookaheadSec = _options.ConflictLookaheadSec,
                    holdLeadSec = _options.HoldLeadSec,
                    autoHold = _options.AutoHold
                },
                active = _open.Values.OrderBy(c => c.TimeToLossSec).Select(Dto).ToList(),
                // The ten latest, plus any older record whose hold is still stopping a flight (so it can be released).
                resolved = _resolved.Where((c, index) => index < 10 || HoldInForce(c)).Select(Dto).ToList()
            };
        }
    }

    /// <summary>Dispatcher action: hold one flight of an open conflict. The route is not changed.</summary>
    public async Task<Result> HoldAsync(int conflictId, int flightId)
    {
        string callsign;
        lock (_gate)
        {
            var conflict = _open.Values.FirstOrDefault(c => c.Id == conflictId);
            if (conflict == null) return Result.Fail(404, "Conflict is not active");
            if (flightId != conflict.FlightA && flightId != conflict.FlightB) return Result.Fail(400, "Flight is not part of this conflict");
            if (HoldInForce(conflict)) return Result.Fail(409, "A flight is already held for this conflict");
            if (!store.HoldForConflict(flightId)) return Result.Fail(409, "Only an airborne flight can be held");
            ForgetHold(flightId);
            conflict.HeldFlightId = flightId;
            callsign = flightId == conflict.FlightA ? conflict.CallsignA : conflict.CallsignB;
            conflict.Recommendation = $"{callsign} is held by the dispatcher and resumes automatically once the other flight has cleared.";
        }
        await notifier.ToAll("FlightUpdated", new { flightId, status = "Holding" });
        await PublishAsync();
        return Result.Done(new { flightId, callsign, status = "Holding" });
    }

    /// <summary>Dispatcher action: resume a flight stopped by a conflict hold, on its approved route.</summary>
    public async Task<Result> ReleaseAsync(int flightId)
    {
        lock (_gate)
        {
            if (!store.ReleaseConflictHold(flightId)) return Result.Fail(409, "Flight is not held by a conflict action");
            ForgetHold(flightId);
        }
        await notifier.ToAll("FlightUpdated", new { flightId, status = "Airborne" });
        await PublishAsync();
        return Result.Done(new { flightId, status = "Airborne" });
    }

    // ----- detection ------------------------------------------------------------------------------

    private Hit Analyse(GeoPoint[] pa, double[] aa, GeoPoint[] pb, double[] ab)
    {
        double step = _options.ConflictStepSec;
        bool loss = false;
        double bestKm = double.MaxValue;
        double bestSec = 0;
        double bestFt = 0;
        GeoPoint bestAt = default;
        int bestStep = 0;

        int segments = Math.Min(pa.Length, pb.Length) - 1;
        for (int k = 0; k < segments; k++)
        {
            for (int s = 0; s < SubSteps; s++)
            {
                double f = (double)s / SubSteps;
                double altA = aa[k] + (aa[k + 1] - aa[k]) * f;
                double altB = ab[k] + (ab[k + 1] - ab[k]) * f;
                if (altA < _options.IgnoreBelowFt || altB < _options.IgnoreBelowFt) continue;

                var a = Geo.Lerp(pa[k], pa[k + 1], f);
                var b = Geo.Lerp(pb[k], pb[k + 1], f);
                double km = Km(a, b);
                if (km >= _options.HorizontalSeparationKm) continue;
                double ft = Math.Abs(altA - altB);
                if (ft >= _options.VerticalSeparationFt) continue;

                loss = true;
                if (km < bestKm)
                {
                    bestKm = km;
                    bestFt = ft;
                    bestSec = (k + f) * step;
                    bestAt = new GeoPoint((a.Lat + b.Lat) / 2, (a.Lon + b.Lon) / 2);
                    bestStep = k;
                }
            }
        }
        return new Hit(loss, bestSec, bestKm, bestFt, bestAt, bestStep);
    }

    private static double Km(GeoPoint a, GeoPoint b)
    {
        double kx = Math.Cos((a.Lat + b.Lat) / 2 * Math.PI / 180) * 111.32;
        double dx = (a.Lon - b.Lon) * kx;
        double dy = (a.Lat - b.Lat) * 110.574;
        return Math.Sqrt(dx * dx + dy * dy);
    }

    private static double AngleDiff(double a, double b) => Math.Abs(((a - b + 540) % 360 + 360) % 360 - 180);

    private bool Track((int, int) key, TrackForecast a, TrackForecast b, Hit hit, List<ConflictEvent> events)
    {
        bool created = false;
        if (!_open.TryGetValue(key, out var conflict))
        {
            conflict = new Conflict
            {
                Id = _nextId++,
                FlightA = a.FlightId,
                FlightB = b.FlightId,
                CallsignA = a.Callsign,
                CallsignB = b.Callsign,
                DetectedAt = DateTime.UtcNow
            };
            _open[key] = conflict;
            created = true;
        }

        conflict.Quiet = 0;
        conflict.State = hit.TimeSec <= _options.ConflictStepSec * 0.5 ? ConflictState.Active : ConflictState.Predicted;
        conflict.MinHorizontalKm = hit.HorizontalKm;
        conflict.MinVerticalFt = hit.VerticalFt;
        conflict.TimeToLossSec = hit.TimeSec;
        conflict.Location = hit.At;
        int last = Math.Min(a.Points.Length - 1, hit.Step + 1);
        conflict.PathA = a.Points.Take(last + 1).ToList();
        conflict.PathB = b.Points.Take(Math.Min(b.Points.Length - 1, hit.Step + 1) + 1).ToList();
        conflict.Recommendation = Recommend(conflict, a, b);

        if (created)
        {
            events.Add(new ConflictEvent("Detected", a.FlightId,
                $"{a.Callsign} and {b.Callsign}: predicted {hit.HorizontalKm:0.0} km / {hit.VerticalFt:0} ft in {hit.TimeSec / 60:0.0} min"));
        }
        return created;
    }

    private string Recommend(Conflict conflict, TrackForecast a, TrackForecast b)
    {
        if (conflict.HeldFlightId is { } held)
        {
            string name = held == conflict.FlightA ? conflict.CallsignA : conflict.CallsignB;
            return $"{name} is holding and resumes automatically once the other flight has cleared.";
        }
        if (AngleDiff(a.TrackDeg, b.TrackDeg) > 155)
        {
            return "Opposing traffic on the same track: a hold will not clear this. Propose a reroute or a level change for one flight.";
        }
        var yielding = Yielding(conflict, a, b);
        string other = yielding.FlightId == conflict.FlightA ? conflict.CallsignB : conflict.CallsignA;
        string text = $"Hold {yielding.Callsign} until {other} has passed the crossing, about {conflict.TimeToLossSec / 60:0.0} min ahead.";
        return _options.AutoHold
            ? $"{text} The system holds it automatically {_options.HoldLeadSec / 60:0.#} min before the predicted loss."
            : text;
    }

    /// <summary>The flight that reaches the conflict point later (the farther one) gives way.</summary>
    private static TrackForecast Yielding(Conflict conflict, TrackForecast a, TrackForecast b)
    {
        double da = Km(a.Points[0], conflict.Location);
        double db = Km(b.Points[0], conflict.Location);
        if (Math.Abs(da - db) < 1) return a.Progress <= b.Progress ? a : b;
        return da > db ? a : b;
    }

    private bool CloseStale(HashSet<(int, int)> seen, Dictionary<int, TrackForecast> byId, List<ConflictEvent> events)
    {
        bool any = false;
        foreach (var (key, conflict) in _open.ToList())
        {
            if (seen.Contains(key)) continue;
            bool gone = !byId.ContainsKey(conflict.FlightA) || !byId.ContainsKey(conflict.FlightB);
            if (!gone && ++conflict.Quiet < 2) continue; // two clear checks in a row, so one noisy projection does not flicker

            conflict.State = ConflictState.Resolved;
            conflict.ResolvedAt = DateTime.UtcNow;
            conflict.Resolution = gone
                ? "A flight landed or left the active traffic."
                : conflict.HeldFlightId is { } held
                    ? $"Separation restored by holding {(held == conflict.FlightA ? conflict.CallsignA : conflict.CallsignB)}."
                    : "The paths no longer lose separation.";
            _open.Remove(key);
            _resolved.Insert(0, conflict);
            if (_resolved.Count > KeepResolved) _resolved.RemoveRange(KeepResolved, _resolved.Count - KeepResolved);
            events.Add(new ConflictEvent("Resolved", conflict.FlightA, $"{conflict.CallsignA} and {conflict.CallsignB}: {conflict.Resolution}"));
            any = true;
        }
        return any;
    }

    // ----- actions --------------------------------------------------------------------------------

    private bool ApplyAutoHolds(Dictionary<int, TrackForecast> byId, List<ConflictEvent> events, List<(int FlightId, string Status)> changes)
    {
        if (!_options.AutoHold) return false;
        bool any = false;
        foreach (var conflict in _open.Values)
        {
            if (conflict.HeldFlightId != null || conflict.TimeToLossSec > _options.HoldLeadSec) continue;
            if (!byId.TryGetValue(conflict.FlightA, out var a) || !byId.TryGetValue(conflict.FlightB, out var b)) continue;
            if (AngleDiff(a.TrackDeg, b.TrackDeg) > 155) continue;

            var yielding = Yielding(conflict, a, b);
            if (!yielding.Moving || !store.HoldForConflict(yielding.FlightId)) continue;

            ForgetHold(yielding.FlightId);
            conflict.HeldFlightId = yielding.FlightId;
            conflict.Recommendation = Recommend(conflict, a, b);
            events.Add(new ConflictEvent("Hold", yielding.FlightId,
                $"{yielding.Callsign} held to keep {_options.HorizontalSeparationKm:0.#} km / {_options.VerticalSeparationFt:0} ft from {(yielding.FlightId == conflict.FlightA ? conflict.CallsignB : conflict.CallsignA)}; route unchanged"));
            changes.Add((yielding.FlightId, "Holding"));
            any = true;
        }
        return any;
    }

    private bool ReleaseHolds(List<TrackForecast> forecasts, List<ConflictEvent> events, List<(int FlightId, string Status)> changes)
    {
        bool any = false;
        foreach (var held in forecasts.Where(f => f.ConflictHold && f.ResumePoints != null && f.ResumeAltitudes != null))
        {
            bool expired = held.ConflictHoldSimSec >= _options.MaxHoldSec;
            bool clear = !forecasts.Any(other => other.FlightId != held.FlightId
                && Analyse(held.ResumePoints!, held.ResumeAltitudes!, other.Points, other.Altitudes).Loss);
            if (!expired && !clear) continue;
            if (!store.ReleaseConflictHold(held.FlightId)) continue;

            ForgetHold(held.FlightId);
            events.Add(new ConflictEvent("HoldReleased", held.FlightId,
                expired ? $"{held.Callsign} resumed: maximum hold time reached" : $"{held.Callsign} resumed on its approved route: traffic clear"));
            changes.Add((held.FlightId, "Airborne"));
            any = true;
        }
        return any;
    }

    /// <summary>Drops earlier references to a flight's hold, open or resolved. Call under _gate.</summary>
    private void ForgetHold(int flightId)
    {
        foreach (var conflict in _open.Values.Concat(_resolved).Where(c => c.HeldFlightId == flightId)) conflict.HeldFlightId = null;
    }

    private bool HoldInForce(Conflict c) => c.HeldFlightId is { } held && store.IsConflictHeld(held);

    private object Dto(Conflict c) => new
    {
        id = c.Id,
        state = c.State.ToString(),
        flightA = c.FlightA,
        flightB = c.FlightB,
        callsignA = c.CallsignA,
        callsignB = c.CallsignB,
        minHorizontalKm = Math.Round(c.MinHorizontalKm, 1),
        minVerticalFt = Math.Round(c.MinVerticalFt),
        timeToLossSec = Math.Round(c.TimeToLossSec),
        dangerRadiusKm = _options.HorizontalSeparationKm,
        location = new { lat = Math.Round(c.Location.Lat, 4), lon = Math.Round(c.Location.Lon, 4) },
        pathA = c.PathA.Select(p => new { lat = Math.Round(p.Lat, 3), lon = Math.Round(p.Lon, 3) }).ToList(),
        pathB = c.PathB.Select(p => new { lat = Math.Round(p.Lat, 3), lon = Math.Round(p.Lon, 3) }).ToList(),
        heldFlightId = c.HeldFlightId,
        holdInForce = HoldInForce(c),
        recommendation = c.Recommendation,
        resolution = c.Resolution,
        detectedAt = c.DetectedAt,
        resolvedAt = c.ResolvedAt
    };
}
