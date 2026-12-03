using SkynetDispatch.Server.Domain;
using SkynetDispatch.Server.Domain.Entities;

namespace SkynetDispatch.Server.Services.Routing;

public static class RouteBuilder
{
    public const double CostPerKm = 12;
    private const double WaypointSpacingKm = 300;

    public static Route Direct(Airport origin, Airport destination)
    {
        double distance = Geo.Haversine(origin.Point, destination.Point);
        var route = new Route
        {
            OriginAirportId = origin.AirportId,
            DestAirportId = destination.AirportId,
            DistanceKm = distance,
            BaseCost = distance * CostPerKm
        };

        int segments = Math.Max(1, (int)Math.Ceiling(distance / WaypointSpacingKm));
        for (int i = 0; i <= segments; i++)
        {
            var point = Geo.Lerp(origin.Point, destination.Point, (double)i / segments);
            route.Waypoints.Add(new Waypoint { Seq = i, Latitude = point.Lat, Longitude = point.Lon });
        }
        return route;
    }
}
