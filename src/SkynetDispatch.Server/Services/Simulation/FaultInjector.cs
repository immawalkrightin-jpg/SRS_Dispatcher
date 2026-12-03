using Microsoft.Extensions.Options;
using SkynetDispatch.Server.Domain.Enums;

namespace SkynetDispatch.Server.Services.Simulation;

public record InjectedFault(FlightView Flight, FaultScenario Scenario, double TemperatureC);

public class FaultInjector(FlightStateStore store, ClimateField climate, IOptions<SimulationOptions> options)
{
    public InjectedFault? TryStart()
    {
        var rng = Random.Shared;
        if (rng.NextDouble() >= options.Value.FaultRate) return null;

        var candidates = store.ActiveViews()
            .Where(v => v.Status == FlightStatus.Airborne && v.Fault == null)
            .ToList();
        if (candidates.Count == 0) return null;

        return StartFor(candidates[rng.Next(candidates.Count)].FlightId);
    }

    public InjectedFault? StartFor(int flightId)
    {
        var flight = store.View(flightId);
        if (flight == null || flight.Status != FlightStatus.Airborne || flight.Fault != null) return null;

        var rng = Random.Shared;
        var weather = climate.Sample(flight.Position.Lat, flight.Position.Lon);
        var scenario = new FaultScenario
        {
            Kind = PickKind(weather, rng),
            Side = rng.Next(2),
            RampSeconds = rng.Next(40, 100),
            Transient = rng.NextDouble() < 0.3
        };
        return store.SetFault(flightId, scenario)
            ? new InjectedFault(flight, scenario, weather.TemperatureC)
            : null;
    }

    private static FaultKind PickKind(ClimateSample weather, Random rng)
    {
        var weights = new (FaultKind Kind, double Weight)[]
        {
            (FaultKind.EngineOverheat, weather.TemperatureC > 26 ? 6 : 3),
            (FaultKind.FuelLeak, 1),
            (FaultKind.HydraulicLeak, 1.5),
            (FaultKind.PressurizationLoss, 1),
            (FaultKind.PitotIcing, weather.TemperatureC < 10 ? 2.5 : 0)
        };

        double pick = rng.NextDouble() * weights.Sum(w => w.Weight);
        foreach (var (kind, weight) in weights)
        {
            if (pick < weight) return kind;
            pick -= weight;
        }
        return FaultKind.EngineOverheat;
    }
}
