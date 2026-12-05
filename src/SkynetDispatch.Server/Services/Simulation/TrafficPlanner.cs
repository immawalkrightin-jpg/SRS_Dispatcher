using SkynetDispatch.Server.Domain;
using SkynetDispatch.Server.Domain.Entities;

namespace SkynetDispatch.Server.Services.Simulation;

/// <summary>One scheduled or active flight as the planner sees it.</summary>
public record PlannedLeg(int OriginId, int DestId, GeoPoint From, GeoPoint To, int AltitudeFt, DateTime Departure);

/// <summary>The flights that already occupy corridors, airports, flight levels and departure slots.</summary>
public class TrafficLoad
{
    private readonly List<PlannedLeg> _legs = new();
    private (int A, int B)[] _recent = Array.Empty<(int, int)>();

    public IReadOnlyList<PlannedLeg> Legs => _legs;

    public bool HasRecent => _recent.Length > 0;

    public void Add(PlannedLeg leg) => _legs.Add(leg);

    /// <summary>Corridors chosen shortly before this load was built (see <see cref="RecentTraffic"/>).</summary>
    public void SetRecent((int A, int B)[] recent) => _recent = recent;

    public int AirportCount(int airportId) => _legs.Count(l => l.OriginId == airportId || l.DestId == airportId);

    public int CorridorCount(int a, int b) =>
        _legs.Count(l => (l.OriginId == a && l.DestId == b) || (l.OriginId == b && l.DestId == a));

    /// <summary>How many of the recently planned flights used this airport pair, in either direction.</summary>
    public int RecentCorridorCount(int a, int b) =>
        _recent.Count(r => (r.A == a && r.B == b) || (r.A == b && r.B == a));

    /// <summary>How many of the recently planned flights started or ended at this airport.</summary>
    public int RecentAirportCount(int airportId) =>
        _recent.Count(r => r.A == airportId || r.B == airportId);

    public DateTime? LastDeparture(int originId)
    {
        DateTime? last = null;
        foreach (var leg in _legs)
        {
            if (leg.OriginId == originId && (last == null || leg.Departure > last)) last = leg.Departure;
        }
        return last;
    }
}

/// <summary>
/// The last few corridors the planner chose. A <see cref="TrafficLoad"/> only describes flights that are still
/// scheduled or airborne, so on its own a corridor that has just emptied looks free again and the same few pairs
/// come back every time a flight lands. This short memory keeps them from being the first choice again straight
/// away. It is owned by the singleton EventGenerator and is safe to share between threads.
/// </summary>
public class RecentTraffic(int capacity)
{
    private readonly Queue<(int A, int B)> _queue = new();
    private readonly object _gate = new();

    public void Add(int a, int b)
    {
        if (capacity <= 0) return;
        lock (_gate)
        {
            _queue.Enqueue((a, b));
            while (_queue.Count > capacity) _queue.Dequeue();
        }
    }

    public (int A, int B)[] Snapshot()
    {
        lock (_gate) return _queue.ToArray();
    }
}

/// <summary>
/// Chooses origin, destination, flight level and departure time for generated flights so that traffic is
/// spread out. Before this existed every flight picked two airports uniformly at random, left within one
/// short window and took a random cruise level, so flights piled onto the same airport pairs, crossed each
/// other near the central airports and shared altitudes. Routes themselves are untouched (still direct
/// great-circle routes); only the choices that create them are weighted.
///
/// The pair choice has two modes. Strict mode treats the per-corridor and per-airport caps as hard limits.
/// Relaxed mode (used only when strict mode has nothing left to offer) keeps every penalty, including the
/// crossing penalty, and turns each cap into a steep multiplier instead of a wall, so the least busy corridors
/// are still preferred when the caps cannot all be honoured. It never falls back to a uniform choice.
/// </summary>
public static class TrafficPlanner
{
    private const double MinKm = 400;
    private const double MaxKm = 5000;

    // How much one step past a cap divides a pair's weight in relaxed mode.
    private const double OverCapDivisor = 6.0;

    // Eastbound traffic uses odd thousands, westbound even thousands (RVSM semicircular rule, simplified to
    // the track of the whole route). Within a direction the least-used level is taken.
    private static readonly int[] Eastbound = { 29000, 33000, 37000, 31000, 35000, 39000 };
    private static readonly int[] Westbound = { 30000, 34000, 38000, 32000, 36000, 40000 };

    public static (Airport? Origin, Airport? Destination) PickPair(
        IReadOnlyList<Airport> airports, double maxRangeKm, TrafficLoad load, SimulationOptions options, Random rng, bool relaxed)
    {
        var pairs = new List<(Airport Origin, Airport Destination, double Weight)>();
        double total = 0;
        foreach (var origin in airports)
        {
            foreach (var destination in airports)
            {
                if (origin.AirportId == destination.AirportId) continue;
                double km = Geo.Haversine(origin.Point, destination.Point);
                if (km < MinKm || km > MaxKm || km > maxRangeKm) continue;
                double weight = Weight(origin, destination, load, options, relaxed);
                if (weight <= 0) continue;
                pairs.Add((origin, destination, weight));
                total += weight;
            }
        }
        if (pairs.Count == 0) return (null, null);

        double roll = rng.NextDouble() * total;
        foreach (var pair in pairs)
        {
            roll -= pair.Weight;
            if (roll <= 0) return (pair.Origin, pair.Destination);
        }
        var last = pairs[^1];
        return (last.Origin, last.Destination);
    }

    /// <summary>
    /// Least-used flight level for the direction of travel. Flights already on a level add to its cost, more so when
    /// they fly the same corridor or alongside the candidate, and most of all when they cross it (and do not share an
    /// airport with it): a crossing at the same level is the geometry the conflict monitor reports, while same-level
    /// flights far apart cost little. Note that a short route cannot climb to its assigned level (see
    /// <c>FlightRuntime.AltitudeAt</c>: the peak is limited to 30 ft per km), so this only separates longer routes.
    /// </summary>
    public static int PickLevel(double bearing, Airport origin, Airport destination, TrafficLoad load, SimulationOptions options, Random rng)
    {
        var levels = bearing < 180 ? Eastbound : Westbound;
        int best = levels[0];
        double bestScore = double.MaxValue;
        foreach (var level in levels)
        {
            int sameLevel = 0;
            int sameCorridor = 0;
            int alongside = 0;
            int crossing = 0;
            foreach (var leg in load.Legs)
            {
                if (leg.AltitudeFt != level) continue;
                sameLevel++;
                bool corridor = (leg.OriginId == origin.AirportId && leg.DestId == destination.AirportId)
                                || (leg.OriginId == destination.AirportId && leg.DestId == origin.AirportId);
                if (corridor) sameCorridor++;
                else if (Alongside(origin.Point, destination.Point, leg, options.ParallelCorridorKm)) alongside++;
                else if (!SharesAirport(origin, destination, leg) && Cross(origin.Point, destination.Point, leg.From, leg.To)) crossing++;
            }
            double score = sameLevel + 5.0 * sameCorridor + 3.0 * alongside + 4.0 * crossing + rng.NextDouble() * 0.5;
            if (score < bestScore)
            {
                bestScore = score;
                best = level;
            }
        }
        return best;
    }

    public static DateTime PickDeparture(Airport origin, TrafficLoad load, SimulationOptions options, Random rng)
    {
        var earliest = DateTime.UtcNow.AddSeconds(5);
        var last = load.LastDeparture(origin.AirportId);
        if (last != null)
        {
            var slot = last.Value.AddSeconds(options.MinDepartureGapSec);
            if (slot > earliest) earliest = slot;
        }
        return earliest.AddSeconds(rng.Next(0, Math.Max(1, options.DepartureWindowSec / 3)));
    }

    private static double Weight(Airport origin, Airport destination, TrafficLoad load, SimulationOptions options, bool relaxed)
    {
        int corridor = load.CorridorCount(origin.AirportId, destination.AirportId);
        int originLoad = load.AirportCount(origin.AirportId);
        int destinationLoad = load.AirportCount(destination.AirportId);

        // Steps past a cap: zero while every cap holds.
        int over = Math.Max(0, corridor - options.MaxFlightsPerCorridor + 1)
                   + Math.Max(0, originLoad - options.MaxFlightsPerAirport + 1)
                   + Math.Max(0, destinationLoad - options.MaxFlightsPerAirport + 1);
        if (over > 0 && !relaxed) return 0;

        int crossings = 0;
        int alongside = 0;
        foreach (var leg in load.Legs)
        {
            bool samePair = (leg.OriginId == origin.AirportId && leg.DestId == destination.AirportId)
                            || (leg.OriginId == destination.AirportId && leg.DestId == origin.AirportId);
            if (!samePair && Alongside(origin.Point, destination.Point, leg, options.ParallelCorridorKm)) alongside++;

            if (!SharesAirport(origin, destination, leg) && Cross(origin.Point, destination.Point, leg.From, leg.To)) crossings++;
        }

        int recentCorridor = load.RecentCorridorCount(origin.AirportId, destination.AirportId);
        int recentAirports = load.RecentAirportCount(origin.AirportId) + load.RecentAirportCount(destination.AirportId);

        double weight = 1.0 / ((1 + 2.0 * corridor) * (1 + 0.25 * (originLoad + destinationLoad)) * (1 + 0.35 * crossings)
                               * (1 + 0.6 * alongside) * (1 + 1.5 * recentCorridor) * (1 + 0.1 * recentAirports));
        return over == 0 ? weight : weight / Math.Pow(OverCapDivisor, over);
    }

    /// <summary>True when the leg starts or ends at either airport of the candidate pair, so the two meet at that airport rather than cross.</summary>
    private static bool SharesAirport(Airport origin, Airport destination, PlannedLeg leg) =>
        leg.OriginId == origin.AirportId || leg.OriginId == destination.AirportId
        || leg.DestId == origin.AirportId || leg.DestId == destination.AirportId;

    /// <summary>
    /// True when a leg runs alongside the candidate: each end of one lies near an end of the other, in either
    /// direction. Different airport pairs can share one band of sky (London-Cairo and Paris-Hurghada, say), which
    /// neither the per-pair cap nor the crossing test sees. "Near" is maxKm, tightened for short routes so that
    /// neighbouring but unrelated hops are not counted.
    /// </summary>
    private static bool Alongside(GeoPoint from, GeoPoint to, PlannedLeg leg, double maxKm)
    {
        double near = Math.Min(maxKm, 0.35 * Math.Min(Geo.Haversine(from, to), Geo.Haversine(leg.From, leg.To)));
        return (Geo.Haversine(from, leg.From) <= near && Geo.Haversine(to, leg.To) <= near)
               || (Geo.Haversine(from, leg.To) <= near && Geo.Haversine(to, leg.From) <= near);
    }

    /// <summary>True when segments p1-p2 and p3-p4 cross, treating longitude/latitude as a local flat plane.</summary>
    private static bool Cross(GeoPoint p1, GeoPoint p2, GeoPoint p3, GeoPoint p4)
    {
        double kx = Math.Cos((p1.Lat + p2.Lat + p3.Lat + p4.Lat) / 4 * Math.PI / 180);
        double d1 = Side(p3, p4, p1, kx);
        double d2 = Side(p3, p4, p2, kx);
        double d3 = Side(p1, p2, p3, kx);
        double d4 = Side(p1, p2, p4, kx);
        return d1 * d2 < 0 && d3 * d4 < 0;
    }

    private static double Side(GeoPoint a, GeoPoint b, GeoPoint c, double kx) =>
        ((b.Lon - a.Lon) * kx) * (c.Lat - a.Lat) - (b.Lat - a.Lat) * ((c.Lon - a.Lon) * kx);
}
