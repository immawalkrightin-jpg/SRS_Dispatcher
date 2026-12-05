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

    // ----- traffic spreading (TrafficPlanner) -----------------------------------------------------
    /// <summary>Most scheduled or active flights allowed on one airport pair (either direction).</summary>
    public int MaxFlightsPerCorridor { get; set; } = 2;

    /// <summary>Most scheduled or active flights allowed to use one airport as origin or destination.</summary>
    public int MaxFlightsPerAirport { get; set; } = 8;

    /// <summary>Minimum real seconds between two scheduled departures from the same airport.</summary>
    public int MinDepartureGapSec { get; set; } = 12;

    /// <summary>How many of the most recently planned corridors are remembered and discouraged, so a corridor that has just emptied is not the first choice again.</summary>
    public int RecentCorridorMemory { get; set; } = 24;

    /// <summary>Two different airport pairs count as one shared corridor when their ends are within this many km of each other (less for short routes).</summary>
    public double ParallelCorridorKm { get; set; } = 700;

    // ----- separation and conflict detection (ConflictMonitor) ------------------------------------
    // Units follow the rest of the simulation: kilometres, feet and simulated seconds.

    /// <summary>Minimum horizontal separation. 9.3 km is 5 NM, the usual en-route minimum.</summary>
    public double HorizontalSeparationKm { get; set; } = 9.3;

    /// <summary>Minimum vertical separation. 1000 ft is the RVSM minimum between FL290 and FL410.</summary>
    public double VerticalSeparationFt { get; set; } = 1000;

    /// <summary>How far ahead (simulated seconds) paths are projected. 600 s is 10 simulated minutes.</summary>
    public double ConflictLookaheadSec { get; set; } = 600;

    /// <summary>Spacing (simulated seconds) between projected positions. Gaps between samples are interpolated.</summary>
    public double ConflictStepSec { get; set; } = 30;

    /// <summary>Aircraft below this altitude (departure and arrival phases at an airport) are not checked.</summary>
    public double IgnoreBelowFt { get; set; } = 1500;

    /// <summary>When true the monitor holds the yielding aircraft by itself once a loss of separation is this close.</summary>
    public bool AutoHold { get; set; } = true;

    /// <summary>Simulated seconds before the predicted loss of separation at which AutoHold acts.</summary>
    public double HoldLeadSec { get; set; } = 240;

    /// <summary>A conflict hold is released after this many simulated seconds even if traffic is still close.</summary>
    public double MaxHoldSec { get; set; } = 900;
}
