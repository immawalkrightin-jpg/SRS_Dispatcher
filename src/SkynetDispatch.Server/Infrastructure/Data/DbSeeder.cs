using SkynetDispatch.Server.Domain.Entities;
using SkynetDispatch.Server.Domain.Enums;
using SkynetDispatch.Server.Infrastructure.Security;
using SkynetDispatch.Server.Services.Routing;

namespace SkynetDispatch.Server.Infrastructure.Data;

public static class DbSeeder
{
    private static readonly (string Code, string Name, string Country, double Lat, double Lon, bool Alternate)[] Airports =
    {
        ("CAI", "Cairo International", "Egypt", 30.1219, 31.4056, false),
        ("HRG", "Hurghada International", "Egypt", 27.1783, 33.7994, true),
        ("DXB", "Dubai International", "United Arab Emirates", 25.2532, 55.3657, false),
        ("RUH", "King Khalid International", "Saudi Arabia", 24.9576, 46.6988, false),
        ("AMM", "Queen Alia International", "Jordan", 31.7226, 35.9932, true),
        ("IST", "Istanbul Airport", "Turkey", 41.2753, 28.7519, true),
        ("ATH", "Athens International", "Greece", 37.9364, 23.9445, true),
        ("LCA", "Larnaca International", "Cyprus", 34.8751, 33.6249, true),
        ("FCO", "Rome Fiumicino", "Italy", 41.8003, 12.2389, true),
        ("MAD", "Madrid Barajas", "Spain", 40.4983, -3.5676, false),
        ("CDG", "Paris Charles de Gaulle", "France", 49.0097, 2.5479, false),
        ("LHR", "London Heathrow", "United Kingdom", 51.4700, -0.4543, false),
        ("FRA", "Frankfurt Airport", "Germany", 50.0379, 8.5622, false)
    };

    private static readonly (string Model, int Capacity, double RangeKm)[] AircraftModels =
    {
        ("A320", 180, 6100),
        ("B737-800", 189, 5400),
        ("A321", 220, 5900),
        ("B787-9", 290, 14000),
        ("A330-300", 300, 11000)
    };

    private static readonly (string Name, double Lat, double Lon)[] Stations =
    {
        ("Cairo Met Office", 30.05, 31.23),
        ("Athens Met Office", 37.98, 23.73),
        ("Istanbul Met Office", 41.01, 28.97),
        ("Riyadh Met Office", 24.71, 46.68),
        ("Frankfurt Met Office", 50.11, 8.68),
        ("Mediterranean Buoy", 35.00, 18.00)
    };

    public static void Seed(SkynetDbContext db, PasswordHasher hasher)
    {
        RenameLegacyDispatcher(db);
        if (db.Users.Any()) return;

        User NewUser(string username, string password, string fullName, UserRole role) => new()
        {
            Username = username,
            PasswordHash = hasher.Hash(password),
            FullName = fullName,
            Role = role
        };

        db.Users.AddRange(
            NewUser("admin", "admin123", "System Administrator", UserRole.Admin),
            NewUser("dispatcher1", "dispatch123", "Adel Reda", UserRole.Dispatcher),
            NewUser("dispatcher2", "dispatch123", "Omar Fathy", UserRole.Dispatcher),
            NewUser("pilot1", "pilot123", "Capt. Karim Adel", UserRole.Pilot),
            NewUser("pilot2", "pilot123", "Capt. Nadia Samir", UserRole.Pilot),
            NewUser("pilot3", "pilot123", "Capt. Youssef Hany", UserRole.Pilot),
            NewUser("manager1", "manager123", "Hana Ibrahim", UserRole.Manager));

        db.Airports.AddRange(Airports.Select(a => new Airport
        {
            Code = a.Code,
            Name = a.Name,
            Country = a.Country,
            Latitude = a.Lat,
            Longitude = a.Lon,
            IsAlternate = a.Alternate,
            Status = AirportStatus.Open
        }));

        for (int i = 1; i <= 60; i++)
        {
            var model = AircraftModels[(i - 1) % AircraftModels.Length];
            db.Aircraft.Add(new Aircraft
            {
                Registration = $"SU-A{i:D2}",
                Model = model.Model,
                Capacity = model.Capacity,
                RangeKm = model.RangeKm,
                Status = AircraftStatus.Available
            });
        }

        db.WeatherStations.AddRange(Stations.Select(s => new WeatherStation
        {
            Name = s.Name,
            Latitude = s.Lat,
            Longitude = s.Lon
        }));
        db.SaveChanges();

        var byCode = db.Airports.ToDictionary(a => a.Code);
        var pairs = new[] { ("CAI", "DXB"), ("CAI", "IST"), ("FRA", "LHR"), ("ATH", "FCO"), ("RUH", "AMM"), ("CDG", "MAD") };
        foreach (var (origin, destination) in pairs)
        {
            db.Routes.Add(RouteBuilder.Direct(byCode[origin], byCode[destination]));
        }
        db.SaveChanges();
    }

    /// <summary>
    /// Databases created before the display name changed still hold the old seeded name. Only the dispatcher1
    /// demo account is renamed, and only while it still has the old name; username, role and password are untouched.
    /// </summary>
    private static void RenameLegacyDispatcher(SkynetDbContext db)
    {
        var legacy = db.Users.FirstOrDefault(u => u.Username == "dispatcher1" && u.FullName == "Layla Mansour");
        if (legacy == null) return;
        legacy.FullName = "Adel Reda";
        db.SaveChanges();
    }
}
