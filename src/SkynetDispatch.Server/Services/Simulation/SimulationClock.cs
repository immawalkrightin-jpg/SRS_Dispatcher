using System.Diagnostics;
using Microsoft.Extensions.Options;

namespace SkynetDispatch.Server.Services.Simulation;

public class SimulationClock(IOptions<SimulationOptions> options)
{
    private readonly DateTime _origin = DateTime.UtcNow;
    private readonly Stopwatch _watch = Stopwatch.StartNew();

    public DateTime Now => _origin.AddSeconds(_watch.Elapsed.TotalSeconds * options.Value.TimeScale);

    public double ElapsedHours => _watch.Elapsed.TotalHours * options.Value.TimeScale;
}
