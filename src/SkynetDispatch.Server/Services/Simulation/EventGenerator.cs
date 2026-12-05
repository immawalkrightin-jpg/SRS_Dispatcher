using Microsoft.Extensions.Options;
using SkynetDispatch.Server.Domain;
using SkynetDispatch.Server.Domain.Entities;
using SkynetDispatch.Server.Domain.Enums;
using SkynetDispatch.Server.Services.Routing;

namespace SkynetDispatch.Server.Services.Simulation;

public class EventGenerator(IOptions<SimulationOptions> options)
{
    private static readonly string[] PassengerNames =
    {
        "A. Hassan", "L. Moreau", "K. Tanaka", "S. Al-Farsi", "M. Kowalski", "D. Okafor", "R. Silva", "E. Johansson"
    };

    private static readonly string[] Consequences =
    {
        "Missed bilateral meeting", "Contract signing at risk", "Security protocol change required",
        "Press event cancelled", "Connecting transport lost"
    };

    private static readonly EventType[] RandomEventTypes =
    {
        EventType.MedicalEmergency, EventType.TechnicalFault, EventType.SevereWeather
    };

    private readonly RecentTraffic _recent = new(options.Value.RecentCorridorMemory);

    public double EventRate { get; set; } = options.Value.EventRate;

    public double NonComplianceRate { get; set; } = options.Value.NonComplianceRate;

    public Flight GenerateFlight(IReadOnlyList<Airport> airports, IReadOnlyList<Aircraft> aircraft, int dispatcherId, TrafficLoad? load = null)
    {
        var rng = Random.Shared;
        load ??= new TrafficLoad();
        if (!load.HasRecent) load.SetRecent(_recent.Snapshot());
        double maxRange = aircraft.Count == 0 ? 0 : aircraft.Max(a => a.RangeKm);
        bool relaxed = false;
        for (int attempt = 0; attempt < 40; attempt++)
        {
            // Weighted choice (see TrafficPlanner). Strict mode honours the caps. When it has no pair left (every
            // corridor or airport is full) or keeps failing the route and aircraft checks below, relaxed mode takes
            // over: caps become steep penalties, so the least busy corridors are still preferred.
            if (attempt >= 20) relaxed = true;
            var (origin, destination) = TrafficPlanner.PickPair(airports, maxRange, load, options.Value, rng, relaxed);
            if (origin == null || destination == null)
            {
                if (relaxed) break; // no airport pair is in range at all; more attempts cannot change that
                relaxed = true;
                continue;
            }

            var route = RouteBuilder.Direct(origin, destination);
            if (route.DistanceKm < 400 || route.DistanceKm > 5000) continue;

            var candidates = aircraft.Where(a => a.RangeKm >= route.DistanceKm).ToList();
            if (candidates.Count == 0) continue;
            var chosen = candidates[rng.Next(candidates.Count)];

            double bearing = Geo.Bearing(origin.Point, destination.Point);
            var departure = TrafficPlanner.PickDeparture(origin, load, options.Value, rng);
            int level = TrafficPlanner.PickLevel(bearing, origin, destination, load, options.Value, rng);

            var flight = new Flight
            {
                Callsign = $"SKY{rng.Next(1000, 10000)}",
                Aircraft = chosen,
                Route = route,
                DispatcherId = dispatcherId,
                Status = FlightStatus.Scheduled,
                DepartureTime = departure,
                IsSimulated = true,
                Briefing = new Briefing
                {
                    HeadingDeg = Math.Round(bearing),
                    AltitudeFt = level,
                    SpeedKts = rng.Next(430, 500),
                    SubmittedAt = DateTime.UtcNow
                }
            };

            load.Add(new PlannedLeg(origin.AirportId, destination.AirportId, origin.Point, destination.Point, level, departure));
            _recent.Add(origin.AirportId, destination.AirportId);
            load.SetRecent(_recent.Snapshot());

            int passengers = rng.Next(0, 4);
            for (int i = 0; i < passengers; i++)
            {
                var category = (PassengerCategory)rng.Next(3);
                flight.Passengers.Add(new PriorityPassenger
                {
                    Name = PassengerNames[rng.Next(PassengerNames.Length)],
                    Category = category,
                    ImportanceLevel = category switch
                    {
                        PassengerCategory.Business => rng.Next(1, 3),
                        PassengerCategory.VIP => rng.Next(3, 5),
                        _ => 5
                    },
                    ConsequenceNote = Consequences[rng.Next(Consequences.Length)]
                });
            }
            return flight;
        }
        throw new InvalidOperationException("No feasible simulated flight could be generated");
    }

    public Hazard GenerateHazard(IReadOnlyList<WeatherStation> stations, GeoPoint? near)
    {
        var rng = Random.Shared;
        WeatherStation station;
        GeoPoint center;
        if (near is { } anchor)
        {
            station = stations.OrderBy(s => Geo.Haversine(new GeoPoint(s.Latitude, s.Longitude), anchor)).First();
            center = anchor;
        }
        else
        {
            station = stations[rng.Next(stations.Count)];
            center = new GeoPoint(station.Latitude + (rng.NextDouble() - 0.5) * 8, station.Longitude + (rng.NextDouble() - 0.5) * 10);
        }

        var now = DateTime.UtcNow;
        return new Hazard
        {
            StationId = station.StationId,
            Type = (HazardType)rng.Next(4),
            Latitude = center.Lat,
            Longitude = center.Lon,
            RadiusKm = rng.Next(40, 181),
            Severity = rng.Next(1, 6),
            StartTime = now,
            EndTime = now.AddSeconds(options.Value.HazardDurationSec)
        };
    }

    public FlightEvent? TryGenerateEvent(IReadOnlyList<Flight> airborneFlights)
    {
        if (airborneFlights.Count == 0 || Random.Shared.NextDouble() >= EventRate) return null;
        var flight = airborneFlights[Random.Shared.Next(airborneFlights.Count)];
        return new FlightEvent
        {
            FlightId = flight.FlightId,
            Type = RandomEventTypes[Random.Shared.Next(RandomEventTypes.Length)],
            Severity = Random.Shared.Next(1, 6),
            OccurredAt = DateTime.UtcNow,
            Status = EventStatus.Open
        };
    }

    public FlightEvent? TryGenerateNonCompliance(Flight flight, RouteProposal appliedProposal)
    {
        if (!flight.IsSimulated || Random.Shared.NextDouble() >= NonComplianceRate) return null;
        return new FlightEvent
        {
            FlightId = flight.FlightId,
            Type = EventType.PilotNonCompliance,
            Severity = 3,
            OccurredAt = DateTime.UtcNow,
            Status = EventStatus.Open
        };
    }
}
