using SkynetDispatch.Server.Domain.Enums;

namespace SkynetDispatch.Server.Domain.Entities;

public class Hazard
{
    public int HazardId { get; set; }
    public int StationId { get; set; }
    public HazardType Type { get; set; }
    public double Latitude { get; set; }
    public double Longitude { get; set; }
    public double RadiusKm { get; set; }
    public int Severity { get; set; }
    public DateTime StartTime { get; set; } = DateTime.UtcNow;
    public DateTime? EndTime { get; set; }

    public bool IsActive(DateTime now) => EndTime == null || EndTime > now;

    public bool Crosses(IReadOnlyList<GeoPoint> path)
    {
        if (path.Count == 0) return false;
        var center = new GeoPoint(Latitude, Longitude);
        if (path.Count == 1) return Geo.Haversine(path[0], center) <= RadiusKm;
        for (int i = 1; i < path.Count; i++)
        {
            if (Geo.DistanceToSegmentKm(center, path[i - 1], path[i]) <= RadiusKm) return true;
        }
        return false;
    }
}
