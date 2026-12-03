namespace SkynetDispatch.Server.Services.Simulation;

public class SimulationOptions
{
    public int TickIntervalMs { get; set; } = 50;
    public double TimeScale { get; set; } = 60;
    public double EventRate { get; set; } = 0.02;
    public double HazardRate { get; set; } = 0.03;
    public double NonComplianceRate { get; set; } = 0.3;
    public int SimulatedFlightTarget { get; set; } = 36;
    public int DepartureWindowSec { get; set; } = 90;
    public int SpawnPerSecond { get; set; } = 3;
    public int HazardDurationSec { get; set; } = 180;
    public int PersistIntervalSec { get; set; } = 5;
    public double FaultRate { get; set; } = 0.02;
    public double QuirkRate { get; set; } = 0.1;
    public double AnomalyThreshold { get; set; } = 0.3;
}
