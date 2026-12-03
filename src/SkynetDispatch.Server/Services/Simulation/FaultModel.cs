namespace SkynetDispatch.Server.Services.Simulation;

public enum FlightQuirk { None, GyroDrift, WeakWindCompensation, SluggishAutopilot }

public enum FaultKind { EngineOverheat, FuelLeak, HydraulicLeak, PressurizationLoss, PitotIcing }

public record QuirkProfile(double InterceptGain, double WindCompensation, double LagSeconds, double BiasWalkDegPerRootHour)
{
    public static QuirkProfile For(FlightQuirk quirk) => quirk switch
    {
        FlightQuirk.GyroDrift => new QuirkProfile(0.4, 0.95, 25, 6.0),
        FlightQuirk.WeakWindCompensation => new QuirkProfile(0.5, 0.0, 25, 0.15),
        FlightQuirk.SluggishAutopilot => new QuirkProfile(1.0, 0.9, 300, 0.15),
        _ => new QuirkProfile(1.2, 0.95, 20, 0.15)
    };

    public static FlightQuirk Roll(Random rng, double rate)
    {
        if (rng.NextDouble() >= rate) return FlightQuirk.None;
        return (FlightQuirk)rng.Next(1, 4);
    }
}

public class FaultScenario
{
    public FaultKind Kind { get; init; }
    public int Side { get; init; }
    public double RampSeconds { get; init; } = 60;
    public bool Transient { get; init; }
    public double ElapsedSeconds { get; private set; }
    public double Severity { get; private set; }
    public bool Escalated { get; set; }

    public bool Finished => Transient && ElapsedSeconds > 2 * RampSeconds;

    public void Advance(double seconds)
    {
        ElapsedSeconds += seconds;
        double x = ElapsedSeconds / RampSeconds;
        Severity = Transient
            ? (x >= 2 ? 0 : 0.7 * Math.Sin(Math.PI * x / 2))
            : Math.Min(1, x);
    }
}
