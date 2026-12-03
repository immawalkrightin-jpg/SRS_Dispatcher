namespace SkynetDispatch.Server.Domain.Entities;

public class Route
{
    public int RouteId { get; set; }
    public int OriginAirportId { get; set; }
    public Airport OriginAirport { get; set; } = null!;
    public int DestAirportId { get; set; }
    public Airport DestAirport { get; set; } = null!;
    public double DistanceKm { get; set; }
    public double BaseCost { get; set; }
    public List<Waypoint> Waypoints { get; set; } = new();
}
