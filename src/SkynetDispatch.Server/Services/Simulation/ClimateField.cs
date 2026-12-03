using SkynetDispatch.Server.Domain;

namespace SkynetDispatch.Server.Services.Simulation;

public record ClimateSample(double TemperatureC, double PressureHpa, double WindEastMs, double WindNorthMs)
{
    public double WindSpeedMs => Math.Sqrt(WindEastMs * WindEastMs + WindNorthMs * WindNorthMs);

    public double WindFromDeg => (Math.Atan2(-WindEastMs, -WindNorthMs) * 180.0 / Math.PI + 360.0) % 360.0;
}

public class ClimateField(SimulationClock clock)
{
    private const double EarthRotation = 7.292e-5;
    private const double CruiseAirDensity = 0.8;
    private const double MaxWindMs = 75;

    private sealed record PressureSystem(
        double Lat, double Lon, double AmplitudeHpa, double SigmaKm, double DriftLonPerHour, double MeanderDeg, double Phase);

    private static readonly PressureSystem[] Systems = BuildSystems();

    private static PressureSystem[] BuildSystems()
    {
        var rng = new Random(42);
        var systems = new PressureSystem[14];
        for (int i = 0; i < systems.Length; i++)
        {
            double lat = rng.NextDouble() * 120 - 60;
            double amplitude = (i % 2 == 0 ? 1 : -1) * (10 + rng.NextDouble() * 18);
            double drift = Math.Abs(lat) > 28 ? 0.3 + rng.NextDouble() * 0.5 : -0.1 - rng.NextDouble() * 0.2;
            systems[i] = new PressureSystem(
                lat,
                rng.NextDouble() * 360 - 180,
                amplitude,
                700 + rng.NextDouble() * 700,
                drift,
                3 + rng.NextDouble() * 5,
                rng.NextDouble() * Math.PI * 2);
        }
        return systems;
    }

    public ClimateSample Sample(double lat, double lon)
    {
        var time = clock.Now;
        double hours = clock.ElapsedHours;
        double pressure = Pressure(lat, lon, hours);
        var (east, north) = Wind(lat, lon, hours);
        return new ClimateSample(Temperature(lat, lon, time, pressure), pressure, east, north);
    }

    public double PressureAt(double lat, double lon) => Pressure(lat, lon, clock.ElapsedHours);

    private static double Pressure(double lat, double lon, double hours)
    {
        var point = new GeoPoint(lat, lon);
        double pressure = 1013.25;
        foreach (var system in Systems)
        {
            double centerLat = system.Lat + system.MeanderDeg * Math.Sin(2 * Math.PI * hours / 36.0 + system.Phase);
            double centerLon = WrapLongitude(system.Lon + system.DriftLonPerHour * hours);
            double distance = Geo.Haversine(point, new GeoPoint(centerLat, centerLon));
            pressure += system.AmplitudeHpa * Math.Exp(-(distance * distance) / (2 * system.SigmaKm * system.SigmaKm));
        }
        return pressure;
    }

    private static (double East, double North) Wind(double lat, double lon, double hours)
    {
        const double halfStep = 0.5;
        double dpDy = (Pressure(lat + halfStep, lon, hours) - Pressure(lat - halfStep, lon, hours)) * 100.0
                      / (2 * halfStep * 111_200.0);
        double cosLat = Math.Max(0.1, Math.Cos(lat * Math.PI / 180.0));
        double dpDx = (Pressure(lat, lon + halfStep, hours) - Pressure(lat, lon - halfStep, hours)) * 100.0
                      / (2 * halfStep * 111_200.0 * cosLat);

        double sinLat = Math.Sin(lat * Math.PI / 180.0);
        double clamped = Math.Abs(sinLat) < 0.25 ? 0.25 * Math.Sign(sinLat == 0 ? 1 : sinLat) : sinLat;
        double coriolis = 2 * EarthRotation * clamped;
        double equatorFade = Math.Min(1.0, Math.Abs(sinLat) / 0.25);

        double east = -dpDy / (CruiseAirDensity * coriolis) * equatorFade;
        double north = dpDx / (CruiseAirDensity * coriolis) * equatorFade;

        double jet = 22.0 * Math.Exp(-Math.Pow((Math.Abs(lat) - 42.0) / 11.0, 2));
        east += jet;

        double speed = Math.Sqrt(east * east + north * north);
        if (speed > MaxWindMs)
        {
            east *= MaxWindMs / speed;
            north *= MaxWindMs / speed;
        }
        return (east, north);
    }

    private static double Temperature(double lat, double lon, DateTime time, double pressure)
    {
        double latRad = lat * Math.PI / 180.0;
        double dayOfYear = time.DayOfYear + time.Hour / 24.0;
        double declination = -23.44 * Math.Cos(2 * Math.PI * (dayOfYear + 10) / 365.0);
        double baseTemp = 30.0 - 55.0 * Math.Pow(Math.Sin(latRad), 2);
        double seasonal = 14.0 * (declination / 23.44) * Math.Sin(latRad);
        double continental = 5.0 * Math.Sin(lon * Math.PI / 90.0 + 1.3) * Math.Cos(latRad * 1.5)
                             + 3.0 * Math.Sin(lon * Math.PI / 45.0 + lat * 0.05);
        double localHour = (time.Hour + time.Minute / 60.0 + lon / 15.0 + 48.0) % 24.0;
        double diurnal = 3.5 * Math.Cos(2 * Math.PI * (localHour - 15.0) / 24.0);
        double synoptic = 0.08 * (pressure - 1013.25);
        return baseTemp + seasonal + continental + diurnal + synoptic;
    }

    private static double WrapLongitude(double lon)
    {
        double wrapped = (lon + 180.0) % 360.0;
        if (wrapped < 0) wrapped += 360.0;
        return wrapped - 180.0;
    }
}
