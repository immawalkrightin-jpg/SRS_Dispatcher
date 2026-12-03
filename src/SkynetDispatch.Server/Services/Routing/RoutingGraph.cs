using SkynetDispatch.Server.Domain;
using SkynetDispatch.Server.Domain.Entities;

namespace SkynetDispatch.Server.Services.Routing;

public sealed class RoutingGraph
{
    public const int Source = 0;
    public const int Target = 1;
    private const int RingPoints = 12;

    private readonly double[,] _distance;
    private readonly double[,] _exposure;

    public IReadOnlyList<GeoPoint> Nodes { get; }

    public int Count => Nodes.Count;

    public RoutingGraph(GeoPoint from, GeoPoint to, IReadOnlyList<Hazard> hazards)
    {
        var nodes = new List<GeoPoint> { from, to };
        foreach (var hazard in hazards)
        {
            var center = new GeoPoint(hazard.Latitude, hazard.Longitude);
            for (int k = 0; k < RingPoints; k++)
            {
                nodes.Add(Geo.Offset(center, k * 360.0 / RingPoints, hazard.RadiusKm * 1.25 + 25));
            }
        }

        Nodes = nodes;
        int n = nodes.Count;
        _distance = new double[n, n];
        _exposure = new double[n, n];

        for (int i = 0; i < n; i++)
        {
            for (int j = i + 1; j < n; j++)
            {
                double distance = Geo.Haversine(nodes[i], nodes[j]);
                double exposure = 0;
                foreach (var hazard in hazards)
                {
                    var center = new GeoPoint(hazard.Latitude, hazard.Longitude);
                    if (Geo.DistanceToSegmentKm(center, nodes[i], nodes[j]) <= hazard.RadiusKm)
                    {
                        exposure += hazard.Severity / 5.0;
                    }
                }
                _distance[i, j] = distance;
                _distance[j, i] = distance;
                _exposure[i, j] = exposure;
                _exposure[j, i] = exposure;
            }
        }
    }

    public double Distance(int a, int b) => _distance[a, b];

    public double Exposure(int a, int b) => _exposure[a, b];

    public IReadOnlyList<int> Trace(int[] previous)
    {
        var path = new List<int>();
        for (int v = Target; v != -1; v = previous[v])
        {
            path.Add(v);
            if (path.Count > Count) break;
        }
        path.Reverse();
        return path.Count > 1 && path[0] == Source ? path : new List<int> { Source, Target };
    }

    public Route ToRoute(Airport from, Airport to, IReadOnlyList<int> order)
    {
        var route = new Route { OriginAirportId = from.AirportId, DestAirportId = to.AirportId };
        double total = 0;
        for (int i = 0; i < order.Count; i++)
        {
            var node = Nodes[order[i]];
            route.Waypoints.Add(new Waypoint { Seq = i, Latitude = node.Lat, Longitude = node.Lon });
            if (i > 0) total += Distance(order[i - 1], order[i]);
        }
        route.DistanceKm = total;
        route.BaseCost = total * RouteBuilder.CostPerKm;
        return route;
    }
}
