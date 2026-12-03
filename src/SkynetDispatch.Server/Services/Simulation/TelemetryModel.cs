namespace SkynetDispatch.Server.Services.Simulation;

public record TelemetryReading(string Key, string Label, double Value, string Unit, double Min, double Max)
{
    public bool OutOfRange => Value < Min || Value > Max;

    public double Deviation
    {
        get
        {
            double width = Math.Max(1e-9, Max - Min);
            double excess = Value < Min ? Min - Value : Value > Max ? Value - Max : 0;
            return Math.Min(1, excess / width);
        }
    }
}

public record TelemetryComponent(string Id, string Name, IReadOnlyList<TelemetryReading> Readings);

public record TelemetrySnapshot(IReadOnlyList<TelemetryComponent> Components)
{
    public double Score => Components.SelectMany(c => c.Readings).Sum(r => r.Deviation);
}

public static class TelemetryModel
{
    public static TelemetrySnapshot Build(FlightView view, ClimateSample climate, bool noise)
    {
        var rng = Random.Shared;
        double Jitter(double value, double relative) => noise ? value * (1 + (rng.NextDouble() - 0.5) * 2 * relative) : value;

        var fault = view.Fault;
        double severity = fault?.Severity ?? 0;
        double altitudeKm = view.AltitudeFt * 0.0003048;
        double staticAirTemp = climate.TemperatureC - 6.5 * Math.Min(altitudeKm, 11.0);

        double Fault(FaultKind kind, int side = -1) =>
            fault != null && fault.Kind == kind && (side < 0 || fault.Side == side) ? severity : 0;

        TelemetryComponent Engine(int side, string id, string name)
        {
            double overheat = Fault(FaultKind.EngineOverheat, side);
            double egtBase = 545 + 1.1 * (climate.TemperatureC - 15);
            return new TelemetryComponent(id, name, new[]
            {
                new TelemetryReading("n1", "Fan speed N1", Jitter(86, 0.008), "%", 80, 95),
                new TelemetryReading("egt", "Exhaust gas temperature", Jitter(egtBase + 170 * overheat, 0.006), "\u00b0C", 480, 620),
                new TelemetryReading("oilTemp", "Oil temperature", Jitter(98 + 48 * overheat, 0.01), "\u00b0C", 80, 120),
                new TelemetryReading("oilPressure", "Oil pressure", Jitter(58 - 22 * overheat, 0.01), "psi", 40, 75),
                new TelemetryReading("vibration", "Vibration", Jitter(0.8 + 2.6 * overheat, 0.03), "units", 0, 2.5),
                new TelemetryReading("fuelFlow", "Fuel flow", Jitter(2350, 0.01), "kg/h", 1800, 2900)
            });
        }

        double leak = Fault(FaultKind.FuelLeak);
        var fuel = new TelemetryComponent("fuel", "Fuel system", new[]
        {
            new TelemetryReading("total", "Total fuel", Jitter(view.FuelKg, 0.002), "kg", 4000, 120000),
            new TelemetryReading("imbalance", "Tank imbalance", Jitter(120 + 3200 * leak, 0.05), "kg", 0, 1200),
            new TelemetryReading("mismatch", "Fuel used versus flow", Jitter(4000 * leak, 0.05), "kg", -800, 800)
        });

        double hydraulic = Fault(FaultKind.HydraulicLeak);
        int hydraulicSide = fault?.Kind == FaultKind.HydraulicLeak ? fault.Side : -1;
        var hydraulics = new TelemetryComponent("hydraulics", "Hydraulic system", new[]
        {
            new TelemetryReading("pressureA", "System A pressure", Jitter(3000 - (hydraulicSide == 0 ? 1400 * hydraulic : 0), 0.004), "psi", 2800, 3200),
            new TelemetryReading("pressureB", "System B pressure", Jitter(3000 - (hydraulicSide == 1 ? 1400 * hydraulic : 0), 0.004), "psi", 2800, 3200),
            new TelemetryReading("reservoir", "Reservoir quantity", Jitter(96 - 55 * hydraulic, 0.005), "%", 70, 100)
        });

        double pressure = Fault(FaultKind.PressurizationLoss);
        var pressurization = new TelemetryComponent("pressurization", "Pressurization", new[]
        {
            new TelemetryReading("cabinAltitude", "Cabin altitude", Jitter(Math.Min(8000, view.AltitudeFt * 0.2) + 9000 * pressure, 0.01), "ft", 0, 8000),
            new TelemetryReading("differential", "Differential pressure", Jitter(8.6 - 5 * pressure, 0.01), "psi", 7.5, 9.0),
            new TelemetryReading("outflow", "Outflow valve", Jitter(35 + 40 * pressure, 0.02), "%", 20, 60)
        });

        double icing = Fault(FaultKind.PitotIcing);
        var navigation = new TelemetryComponent("navigation", "Navigation and autopilot", new[]
        {
            new TelemetryReading("irsDrift", "Inertial drift", Jitter(0.5 + (view.Quirk == FlightQuirk.GyroDrift ? 3.0 : 0), 0.08), "nm/h", 0, 2.0),
            new TelemetryReading("airspeedDisagree", "Airspeed disagreement", Jitter(1 + 38 * icing, 0.05), "kt", 0, 5),
            new TelemetryReading("lateralLag", "Autopilot lateral response", Jitter(view.Quirk == FlightQuirk.SluggishAutopilot ? 9 : 3, 0.05), "s", 1.5, 6),
            new TelemetryReading("windError", "Wind estimate error", Jitter(view.Quirk == FlightQuirk.WeakWindCompensation ? 14 : 2, 0.08), "kt", 0, 10)
        });

        var airframe = new TelemetryComponent("airframe", "Airframe", new[]
        {
            new TelemetryReading("staticAirTemp", "Static air temperature", Jitter(staticAirTemp, 0.002), "\u00b0C", -80, 50),
            new TelemetryReading("ice", "Ice accretion", Jitter(60 * icing, 0.05), "%", 0, 10),
            new TelemetryReading("structuralVibration", "Structural vibration", Jitter(0.2, 0.1), "g", 0, 0.6)
        });

        return new TelemetrySnapshot(new[]
        {
            Engine(0, "engine-left", "Left engine"),
            Engine(1, "engine-right", "Right engine"),
            fuel,
            hydraulics,
            pressurization,
            navigation,
            airframe
        });
    }
}
