namespace SkynetDispatch.Server.Domain.Entities;

public class Waypoint
{
    public int WaypointId { get; set; }
    public int RouteId { get; set; }
    public int Seq { get; set; }
    public double Latitude { get; set; }
    public double Longitude { get; set; }
}
