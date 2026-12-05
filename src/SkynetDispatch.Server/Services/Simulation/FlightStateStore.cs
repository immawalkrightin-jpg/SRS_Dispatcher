using SkynetDispatch.Server.Domain;
using SkynetDispatch.Server.Domain.Enums;

namespace SkynetDispatch.Server.Services.Simulation;

public record FlightView(
    int FlightId,
    string Callsign,
    FlightStatus Status,
    GeoPoint Position,
    double Heading,
    double PlannedHeading,
    double Track,
    double GroundSpeedKts,
    double AltitudeFt,
    double CrossTrackKm,
    double Progress,
    double TotalKm,
    double SpeedKts,
    double FuelKg,
    bool NonCompliant,
    int RouteId,
    FlightQuirk Quirk,
    FaultScenario? Fault);

public record ActivePath(int FlightId, string Callsign, int? PilotId, IReadOnlyList<GeoPoint> Path);

/// <summary>
/// Projected positions and altitudes at 0, step, 2*step ... simulated seconds. For a flight under a conflict
/// hold, Resume* hold the projection as if it were released now.
/// </summary>
public record TrackForecast(
    int FlightId, string Callsign, bool Moving, bool ConflictHold, double ConflictHoldSimSec, double Progress, double TrackDeg,
    GeoPoint[] Points, double[] Altitudes, GeoPoint[]? ResumePoints, double[]? ResumeAltitudes);

public record DirtyFlight(int FlightId, double Progress, FlightStatus Status);

public class FlightRuntime
{
    public const double BurnKgPerHour = 4700;

    private const double KnotsToMs = 0.514444;
    private const double DegToRad = Math.PI / 180.0;
    private const double RadToDeg = 180.0 / Math.PI;
    private const double MaxIntercept = 30;
    private const double MinRampFraction = 0.12;
    private const double MaxRampFraction = 0.4;
    private const double RampKm = 200;
    private const double PeakFtPerKm = 30;

    private double[] _cumulative = Array.Empty<double>();
    private int _segment = 1;
    private double _entryAltitudeFt;

    public int FlightId { get; init; }
    public string Callsign { get; init; } = "";
    public int? PilotId { get; init; }
    public bool IsSimulated { get; init; }
    public FlightQuirk Quirk { get; init; }
    public int RouteId { get; set; }
    public FlightStatus Status { get; set; }
    public double SpeedKts { get; set; } = 450;
    public double CruiseAltitudeFt { get; set; } = 35000;
    public double Progress { get; private set; }
    public double TotalKm { get; private set; }
    public GeoPoint Position { get; private set; }
    public double HeadingDeg { get; private set; }
    public double PlannedHeadingDeg { get; private set; }
    public double TrackDeg { get; private set; }
    public double GroundSpeedKts { get; private set; }
    public double CrossTrackKm { get; private set; }
    public double BiasDeg { get; private set; }
    public double FuelKg { get; private set; }
    public bool NonCompliant { get; set; }
    public bool Dirty { get; set; }
    public bool AnomalyFlagged { get; set; }
    public FaultScenario? Fault { get; set; }
    public List<GeoPoint> Path { get; private set; } = new();

    /// <summary>Set while the flight is held by the conflict monitor (or a dispatcher conflict action).</summary>
    public bool ConflictHold { get; set; }

    /// <summary>Simulated seconds the current conflict hold has lasted.</summary>
    public double ConflictHoldSimSec { get; set; }

    private const double OffRouteKm = 3;

    /// <summary>
    /// Predicted position and altitude `seconds` ahead (simulated seconds). A flight that is not Airborne
    /// stays where it is unless `assumeMoving` is set (used to test whether a conflict hold can be released).
    /// Flights near their route follow the route; a flight that is off the approved route is projected
    /// along its current ground track instead.
    /// </summary>
    public (GeoPoint Point, double AltitudeFt) PredictAt(double seconds, bool assumeMoving = false)
    {
        bool moving = Status == FlightStatus.Airborne || assumeMoving;
        if (!moving || Path.Count < 2 || seconds <= 0) return (Position, AltitudeFt);

        double speed = GroundSpeedKts > 0 ? GroundSpeedKts : SpeedKts;
        double km = speed * KnotsToMs * seconds / 1000.0;
        double progress = TotalKm > 0 ? Math.Min(1, Progress + km / TotalKm) : 1;
        double altitude = AltitudeAt(progress);
        if (NonCompliant || Math.Abs(CrossTrackKm) > OffRouteKm) return (Geo.Offset(Position, TrackDeg, km), altitude);
        return (Locate(progress).Point, altitude);
    }

    // Climb and descent each take about RampKm (12% to 40% of the path), and short paths peak below
    // cruise. _entryAltitudeFt is the altitude held when the current path was assigned in flight.
    public double AltitudeFt => AltitudeAt(Progress);

    public double AltitudeAt(double progress)
    {
        progress = Math.Clamp(progress, 0, 1);
        if (TotalKm <= 0) return 0;
        double ramp = Math.Clamp(RampKm / TotalKm, MinRampFraction, MaxRampFraction);
        double peak = Math.Min(CruiseAltitudeFt, TotalKm * PeakFtPerKm);
        double descent = Math.Clamp((1 - progress) / ramp, 0, 1);
        if (_entryAltitudeFt > peak)
        {
            return descent < 1
                ? peak * descent
                : _entryAltitudeFt + (peak - _entryAltitudeFt) * Math.Clamp(progress / (1 - ramp), 0, 1);
        }
        double climb = _entryAltitudeFt + (peak - _entryAltitudeFt) * Math.Clamp(progress / ramp, 0, 1);
        return Math.Min(climb, peak * descent);
    }

    public void Initialize(IEnumerable<GeoPoint> points, double progress)
    {
        SetGeometry(points);
        _entryAltitudeFt = 0;
        Progress = Math.Clamp(progress, 0, 1);
        var (point, heading, segment) = Locate(Progress);
        Position = point;
        HeadingDeg = heading;
        PlannedHeadingDeg = heading;
        TrackDeg = heading;
        GroundSpeedKts = SpeedKts;
        CrossTrackKm = 0;
        _segment = segment;
        FuelKg = 3500 + 1.3 * (BurnKgPerHour / 830.0) * TotalKm * (1 - Progress);
    }

    public void ReplacePath(IEnumerable<GeoPoint> points)
    {
        _entryAltitudeFt = AltitudeFt;
        SetGeometry(points);
        _segment = 1;
        Project(out double along, out double cross, out double bearing);
        Progress = TotalKm > 0 ? Math.Clamp(along / TotalKm, 0, 1) : 1;
        CrossTrackKm = cross;
        PlannedHeadingDeg = bearing;
    }

    public void MarkLanded()
    {
        Progress = 1;
        Status = FlightStatus.Landed;
    }

    public GeoPoint PointAt(double fraction) => Locate(fraction).Point;

    public List<GeoPoint> Remaining()
    {
        var remaining = new List<GeoPoint> { Position };
        double travelled = Math.Clamp(Progress, 0, 1) * TotalKm;
        for (int i = 1; i < Path.Count; i++)
        {
            if (_cumulative[i] > travelled) remaining.Add(Path[i]);
        }
        return remaining;
    }

    public void Step(double dtSeconds, ClimateSample climate, Random rng)
    {
        if (Path.Count < 2 || dtSeconds <= 0) return;

        var profile = QuirkProfile.For(Quirk);
        Project(out _, out double crossRight, out double bearing);

        double tas = Math.Max(50, SpeedKts * KnotsToMs);
        double bearingRad = bearing * DegToRad;
        double windCross = climate.WindEastMs * Math.Cos(bearingRad) - climate.WindNorthMs * Math.Sin(bearingRad);

        double intercept = Math.Clamp(-profile.InterceptGain * crossRight, -MaxIntercept, MaxIntercept);
        double windCorrection = Math.Asin(Math.Clamp(-windCross / tas, -0.5, 0.5)) * RadToDeg * profile.WindCompensation;
        double target = Normalize(bearing + intercept + windCorrection - BiasDeg);

        double lag = 1 - Math.Exp(-dtSeconds / profile.LagSeconds);
        HeadingDeg = Normalize(HeadingDeg + ShortestDifference(HeadingDeg, target) * lag);

        BiasDeg = Math.Clamp(
            BiasDeg + Gaussian(rng) * profile.BiasWalkDegPerRootHour * Math.Sqrt(dtSeconds / 3600.0),
            -25, 25);

        double headingRad = HeadingDeg * DegToRad;
        double east = tas * Math.Sin(headingRad) + climate.WindEastMs;
        double north = tas * Math.Cos(headingRad) + climate.WindNorthMs;
        double groundSpeed = Math.Sqrt(east * east + north * north);
        GroundSpeedKts = groundSpeed / KnotsToMs;
        TrackDeg = Normalize(Math.Atan2(east, north) * RadToDeg);
        Position = Geo.Offset(Position, TrackDeg, groundSpeed * dtSeconds / 1000.0);

        double burn = BurnKgPerHour * dtSeconds / 3600.0;
        if (Fault is { Kind: FaultKind.FuelLeak } leak) burn += leak.Severity * 9000.0 * dtSeconds / 3600.0;
        FuelKg = Math.Max(500, FuelKg - burn);

        Project(out double along, out double crossNow, out double bearingNow);
        PlannedHeadingDeg = bearingNow;
        CrossTrackKm = crossNow;
        Progress = TotalKm > 0 ? Math.Clamp(along / TotalKm, 0, 1) : 1;
    }

    private void SetGeometry(IEnumerable<GeoPoint> points)
    {
        Path = points.ToList();
        _cumulative = new double[Path.Count];
        for (int i = 1; i < Path.Count; i++)
        {
            _cumulative[i] = _cumulative[i - 1] + Geo.Haversine(Path[i - 1], Path[i]);
        }
        TotalKm = Path.Count > 0 ? _cumulative[^1] : 0;
    }

    private void Project(out double along, out double crossRight, out double bearing)
    {
        along = 0;
        crossRight = 0;
        bearing = PlannedHeadingDeg;
        if (Path.Count < 2) return;

        int first = Math.Max(1, _segment - 1);
        int last = Math.Min(Path.Count - 1, _segment + 3);
        double kx = Math.Cos(Position.Lat * DegToRad) * 111.32;
        const double ky = 110.574;

        double best = double.MaxValue;
        int bestIndex = first;
        double bestT = 0;
        double bestCross = 0;

        for (int i = first; i <= last; i++)
        {
            var a = Path[i - 1];
            var b = Path[i];
            double ax = (a.Lon - Position.Lon) * kx, ay = (a.Lat - Position.Lat) * ky;
            double bx = (b.Lon - Position.Lon) * kx, by = (b.Lat - Position.Lat) * ky;
            double dx = bx - ax, dy = by - ay;
            double lengthSquared = dx * dx + dy * dy;
            double t = lengthSquared <= 0 ? 0 : Math.Clamp(-(ax * dx + ay * dy) / lengthSquared, 0, 1);
            double distance = Math.Sqrt((ax + t * dx) * (ax + t * dx) + (ay + t * dy) * (ay + t * dy));
            if (distance >= best) continue;

            best = distance;
            bestIndex = i;
            bestT = t;
            double length = Math.Sqrt(lengthSquared);
            bestCross = length <= 0 ? 0 : -((dy * ax - dx * ay) / length);
        }

        _segment = bestIndex;
        along = _cumulative[bestIndex - 1] + bestT * (_cumulative[bestIndex] - _cumulative[bestIndex - 1]);
        crossRight = bestCross;
        bearing = Geo.Bearing(Path[bestIndex - 1], Path[bestIndex]);
    }

    private (GeoPoint Point, double Heading, int Segment) Locate(double fraction)
    {
        if (Path.Count == 0) return (default, 0, 1);
        if (Path.Count == 1 || TotalKm <= 0) return (Path[0], 0, 1);
        double distance = Math.Clamp(fraction, 0, 1) * TotalKm;
        int i = 1;
        while (i < Path.Count - 1 && _cumulative[i] < distance) i++;
        double segment = _cumulative[i] - _cumulative[i - 1];
        double t = segment <= 0 ? 0 : Math.Clamp((distance - _cumulative[i - 1]) / segment, 0, 1);
        return (Geo.Lerp(Path[i - 1], Path[i], t), Geo.Bearing(Path[i - 1], Path[i]), i);
    }

    private static double Normalize(double degrees) => ((degrees % 360.0) + 360.0) % 360.0;

    private static double ShortestDifference(double from, double to) => ((to - from + 540.0) % 360.0 + 360.0) % 360.0 - 180.0;

    private static double Gaussian(Random rng) =>
        Math.Sqrt(-2 * Math.Log(1 - rng.NextDouble())) * Math.Cos(2 * Math.PI * rng.NextDouble());
}

public class FlightStateStore
{
    private readonly object _gate = new();
    private readonly Dictionary<int, FlightRuntime> _flights = new();

    public void Set(FlightRuntime runtime)
    {
        lock (_gate) _flights[runtime.FlightId] = runtime;
    }

    public void Remove(int flightId)
    {
        lock (_gate) _flights.Remove(flightId);
    }

    public int CountSimulated()
    {
        lock (_gate) return _flights.Values.Count(f => f.IsSimulated && f.Status != FlightStatus.Landed);
    }

    public List<int> ActiveIds()
    {
        lock (_gate) return _flights.Values.Where(IsActive).Select(f => f.FlightId).ToList();
    }

    public List<FlightView> ActiveViews()
    {
        lock (_gate) return _flights.Values.Where(IsActive).Select(ToView).ToList();
    }

    public FlightView? View(int flightId)
    {
        lock (_gate) return _flights.TryGetValue(flightId, out var r) ? ToView(r) : null;
    }

    public void SetStatus(int flightId, FlightStatus status)
    {
        lock (_gate)
        {
            if (!_flights.TryGetValue(flightId, out var r)) return;
            r.Status = status;
            r.ConflictHold = false;
            r.Dirty = true;
        }
    }

    public void ApplyRoute(int flightId, IEnumerable<GeoPoint> path, int routeId, bool follow)
    {
        lock (_gate)
        {
            if (!_flights.TryGetValue(flightId, out var r)) return;
            if (follow)
            {
                r.ReplacePath(path);
                r.RouteId = routeId;
                r.NonCompliant = false;
            }
            else
            {
                r.NonCompliant = true;
            }
            if (r.Status == FlightStatus.Holding) r.Status = FlightStatus.Airborne;
            r.ConflictHold = false;
            r.Dirty = true;
        }
    }

    public List<int> Advance(double realSeconds, double timeScale, ClimateField climate)
    {
        double dt = realSeconds * timeScale;
        var landed = new List<int>();
        lock (_gate)
        {
            foreach (var r in _flights.Values)
            {
                if (r.ConflictHold) r.ConflictHoldSimSec += dt;
                if (r.Status != FlightStatus.Airborne) continue;
                r.Step(dt, climate.Sample(r.Position.Lat, r.Position.Lon), Random.Shared);
                r.Dirty = true;
                if (r.Progress >= 0.999)
                {
                    r.MarkLanded();
                    landed.Add(r.FlightId);
                }
            }
        }
        return landed;
    }

    public List<TrackForecast> Forecast(double lookaheadSec, double stepSec)
    {
        int steps = Math.Max(1, (int)Math.Ceiling(lookaheadSec / stepSec));
        lock (_gate)
        {
            var list = new List<TrackForecast>();
            foreach (var r in _flights.Values.Where(IsActive))
            {
                var points = new GeoPoint[steps + 1];
                var altitudes = new double[steps + 1];
                for (int k = 0; k <= steps; k++)
                {
                    var predicted = r.PredictAt(k * stepSec);
                    points[k] = predicted.Point;
                    altitudes[k] = predicted.AltitudeFt;
                }

                GeoPoint[]? resumePoints = null;
                double[]? resumeAltitudes = null;
                if (r.ConflictHold)
                {
                    resumePoints = new GeoPoint[steps + 1];
                    resumeAltitudes = new double[steps + 1];
                    for (int k = 0; k <= steps; k++)
                    {
                        var predicted = r.PredictAt(k * stepSec, assumeMoving: true);
                        resumePoints[k] = predicted.Point;
                        resumeAltitudes[k] = predicted.AltitudeFt;
                    }
                }

                list.Add(new TrackForecast(r.FlightId, r.Callsign, r.Status == FlightStatus.Airborne, r.ConflictHold,
                    r.ConflictHoldSimSec, r.Progress, r.TrackDeg, points, altitudes, resumePoints, resumeAltitudes));
            }
            return list;
        }
    }

    /// <summary>Holds an airborne flight in place for a conflict. Its route and approval are not touched.</summary>
    public bool HoldForConflict(int flightId)
    {
        lock (_gate)
        {
            if (!_flights.TryGetValue(flightId, out var r) || r.Status != FlightStatus.Airborne) return false;
            r.Status = FlightStatus.Holding;
            r.ConflictHold = true;
            r.ConflictHoldSimSec = 0;
            r.Dirty = true;
            return true;
        }
    }

    /// <summary>True while a conflict hold is stopping the flight.</summary>
    public bool IsConflictHeld(int flightId)
    {
        lock (_gate) return _flights.TryGetValue(flightId, out var r) && r.ConflictHold;
    }

    /// <summary>Resumes a flight that a conflict hold stopped, on the same route.</summary>
    public bool ReleaseConflictHold(int flightId)
    {
        lock (_gate)
        {
            if (!_flights.TryGetValue(flightId, out var r) || !r.ConflictHold) return false;
            r.ConflictHold = false;
            r.ConflictHoldSimSec = 0;
            if (r.Status == FlightStatus.Holding) r.Status = FlightStatus.Airborne;
            r.Dirty = true;
            return true;
        }
    }

    public bool SetFault(int flightId, FaultScenario scenario)
    {
        lock (_gate)
        {
            if (!_flights.TryGetValue(flightId, out var r) || r.Fault != null || !IsActive(r)) return false;
            r.Fault = scenario;
            return true;
        }
    }

    public List<int> AdvanceFaults(double seconds)
    {
        var escalated = new List<int>();
        lock (_gate)
        {
            foreach (var r in _flights.Values)
            {
                if (r.Fault == null) continue;
                r.Fault.Advance(seconds);
                if (r.Fault.Finished)
                {
                    r.Fault = null;
                    continue;
                }
                if (!r.Fault.Transient && !r.Fault.Escalated && r.Fault.Severity >= 0.85)
                {
                    r.Fault.Escalated = true;
                    escalated.Add(r.FlightId);
                }
            }
        }
        return escalated;
    }

    public bool UpdateAnomaly(int flightId, bool suspect)
    {
        lock (_gate)
        {
            if (!_flights.TryGetValue(flightId, out var r)) return false;
            bool becameSuspect = suspect && !r.AnomalyFlagged;
            r.AnomalyFlagged = suspect;
            return becameSuspect;
        }
    }

    public List<int> SuspectIds()
    {
        lock (_gate) return _flights.Values.Where(r => r.AnomalyFlagged && IsActive(r)).Select(r => r.FlightId).ToList();
    }

    public List<object> Snapshot()
    {
        lock (_gate)
        {
            return _flights.Values.Select(r => (object)new
            {
                id = r.FlightId,
                callsign = r.Callsign,
                lat = Math.Round(r.Position.Lat, 4),
                lon = Math.Round(r.Position.Lon, 4),
                heading = Math.Round(r.HeadingDeg, 1),
                plannedHeading = Math.Round(r.PlannedHeadingDeg, 1),
                track = Math.Round(r.TrackDeg, 1),
                groundSpeedKts = Math.Round(r.GroundSpeedKts),
                altitudeFt = Math.Round(r.AltitudeFt),
                crossTrackKm = Math.Round(r.CrossTrackKm, 2),
                status = r.Status.ToString(),
                progress = Math.Round(r.Progress, 4),
                nonCompliant = r.NonCompliant
            }).ToList();
        }
    }

    public List<ActivePath> ActivePaths()
    {
        lock (_gate)
        {
            return _flights.Values.Where(IsActive)
                .Select(r => new ActivePath(r.FlightId, r.Callsign, r.PilotId, r.Remaining()))
                .ToList();
        }
    }

    public GeoPoint? RandomAheadPoint(Random rng)
    {
        lock (_gate)
        {
            var active = _flights.Values.Where(IsActive).ToList();
            if (active.Count == 0) return null;
            var r = active[rng.Next(active.Count)];
            return r.PointAt(Math.Min(1, r.Progress + 0.15 + rng.NextDouble() * 0.3));
        }
    }

    public List<DirtyFlight> TakeDirty()
    {
        lock (_gate)
        {
            var dirty = _flights.Values.Where(r => r.Dirty).Select(r => new DirtyFlight(r.FlightId, r.Progress, r.Status)).ToList();
            foreach (var r in _flights.Values) r.Dirty = false;
            return dirty;
        }
    }

    private static FlightView ToView(FlightRuntime r) => new(
        r.FlightId, r.Callsign, r.Status, r.Position, r.HeadingDeg, r.PlannedHeadingDeg, r.TrackDeg,
        r.GroundSpeedKts, r.AltitudeFt, r.CrossTrackKm, r.Progress, r.TotalKm, r.SpeedKts, r.FuelKg,
        r.NonCompliant, r.RouteId, r.Quirk, r.Fault);

    private static bool IsActive(FlightRuntime r) => r.Status == FlightStatus.Airborne || r.Status == FlightStatus.Holding;
}
