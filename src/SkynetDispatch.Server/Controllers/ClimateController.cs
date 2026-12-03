using Microsoft.AspNetCore.Mvc;
using SkynetDispatch.Server.Infrastructure.Security;
using SkynetDispatch.Server.Services.Simulation;

namespace SkynetDispatch.Server.Controllers;

[Route("api/climate")]
[AuthorizeRole]
public class ClimateController(ClimateField climate, SimulationClock clock) : SkynetController
{
    [HttpGet("grid")]
    public IActionResult Grid([FromQuery] double step = 5)
    {
        step = Math.Clamp(step, 2, 15);
        var latitudes = new List<double>();
        for (double lat = 85; lat >= -85; lat -= step) latitudes.Add(lat);
        var longitudes = new List<double>();
        for (double lon = -180; lon < 180; lon += step) longitudes.Add(lon);

        var temperature = new double[latitudes.Count][];
        var pressure = new double[latitudes.Count][];
        var windEast = new double[latitudes.Count][];
        var windNorth = new double[latitudes.Count][];

        for (int row = 0; row < latitudes.Count; row++)
        {
            temperature[row] = new double[longitudes.Count];
            pressure[row] = new double[longitudes.Count];
            windEast[row] = new double[longitudes.Count];
            windNorth[row] = new double[longitudes.Count];
            for (int col = 0; col < longitudes.Count; col++)
            {
                var sample = climate.Sample(latitudes[row], longitudes[col]);
                temperature[row][col] = Math.Round(sample.TemperatureC, 1);
                pressure[row][col] = Math.Round(sample.PressureHpa, 1);
                windEast[row][col] = Math.Round(sample.WindEastMs, 1);
                windNorth[row][col] = Math.Round(sample.WindNorthMs, 1);
            }
        }

        return Ok(new
        {
            simulatedAt = clock.Now,
            step,
            latitudes,
            longitudes,
            temperatureC = temperature,
            pressureHpa = pressure,
            windEastMs = windEast,
            windNorthMs = windNorth
        });
    }

    [HttpGet("sample")]
    public IActionResult Sample([FromQuery] double lat, [FromQuery] double lon)
    {
        var sample = climate.Sample(lat, lon);
        return Ok(new
        {
            simulatedAt = clock.Now,
            temperatureC = Math.Round(sample.TemperatureC, 1),
            pressureHpa = Math.Round(sample.PressureHpa, 1),
            windSpeedMs = Math.Round(sample.WindSpeedMs, 1),
            windFromDeg = Math.Round(sample.WindFromDeg)
        });
    }
}
