namespace SkynetDispatch.Server.Domain;

public readonly record struct GeoPoint(double Lat, double Lon);

public static class Geo
{
    private const double EarthRadiusKm = 6371.0088;

    private static double Rad(double degrees) => degrees * Math.PI / 180.0;

    public static double Haversine(GeoPoint a, GeoPoint b)
    {
        double dLat = Rad(b.Lat - a.Lat);
        double dLon = Rad(b.Lon - a.Lon);
        double h = Math.Sin(dLat / 2) * Math.Sin(dLat / 2)
                   + Math.Cos(Rad(a.Lat)) * Math.Cos(Rad(b.Lat)) * Math.Sin(dLon / 2) * Math.Sin(dLon / 2);
        return 2 * EarthRadiusKm * Math.Asin(Math.Min(1, Math.Sqrt(h)));
    }

    public static double Bearing(GeoPoint a, GeoPoint b)
    {
        double dLat = b.Lat - a.Lat;
        double dLon = (b.Lon - a.Lon) * Math.Cos(Rad((a.Lat + b.Lat) / 2));
        return (Math.Atan2(dLon, dLat) * 180.0 / Math.PI + 360.0) % 360.0;
    }

    public static GeoPoint Lerp(GeoPoint a, GeoPoint b, double t) =>
        new(a.Lat + (b.Lat - a.Lat) * t, a.Lon + (b.Lon - a.Lon) * t);

    public static GeoPoint Offset(GeoPoint origin, double bearingDeg, double km)
    {
        double dLat = km * Math.Cos(Rad(bearingDeg)) / 110.574;
        double dLon = km * Math.Sin(Rad(bearingDeg)) / (111.32 * Math.Cos(Rad(origin.Lat)));
        return new GeoPoint(origin.Lat + dLat, origin.Lon + dLon);
    }

    public static double DistanceToSegmentKm(GeoPoint point, GeoPoint a, GeoPoint b)
    {
        double kx = Math.Cos(Rad(point.Lat)) * 111.32;
        const double ky = 110.574;
        double ax = (a.Lon - point.Lon) * kx, ay = (a.Lat - point.Lat) * ky;
        double bx = (b.Lon - point.Lon) * kx, by = (b.Lat - point.Lat) * ky;
        double dx = bx - ax, dy = by - ay;
        double lengthSquared = dx * dx + dy * dy;
        double t = lengthSquared <= 0 ? 0 : Math.Clamp(-(ax * dx + ay * dy) / lengthSquared, 0, 1);
        double cx = ax + t * dx, cy = ay + t * dy;
        return Math.Sqrt(cx * cx + cy * cy);
    }
}
