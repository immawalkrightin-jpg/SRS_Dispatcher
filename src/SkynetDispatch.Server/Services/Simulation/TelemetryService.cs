namespace SkynetDispatch.Server.Services.Simulation;

public class TelemetryService(FlightStateStore store, ClimateField climate, SimulationClock clock)
{
    public object? Snapshot(int flightId)
    {
        var view = store.View(flightId);
        if (view == null) return null;

        var snapshot = TelemetryModel.Build(view, climate.Sample(view.Position.Lat, view.Position.Lon), noise: true);
        return new
        {
            flightId,
            callsign = view.Callsign,
            sampledAt = clock.Now,
            components = snapshot.Components.Select(c => new
            {
                id = c.Id,
                name = c.Name,
                readings = c.Readings.Select(r => new
                {
                    key = r.Key,
                    label = r.Label,
                    value = Math.Round(r.Value, 2),
                    unit = r.Unit,
                    min = r.Min,
                    max = r.Max,
                    outOfRange = r.OutOfRange
                }).ToList()
            }).ToList()
        };
    }

    public double Score(FlightView view) =>
        TelemetryModel.Build(view, climate.Sample(view.Position.Lat, view.Position.Lon), noise: false).Score;

    public List<object> Suspects()
    {
        var suspects = new List<object>();
        foreach (var id in store.SuspectIds())
        {
            var view = store.View(id);
            if (view == null) continue;
            suspects.Add(new { flightId = id, callsign = view.Callsign, score = Math.Round(Score(view), 2) });
        }
        return suspects;
    }
}
