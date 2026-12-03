using Microsoft.AspNetCore.Mvc;
using SkynetDispatch.Server.Domain.Enums;
using SkynetDispatch.Server.Infrastructure.Security;
using SkynetDispatch.Server.Services.Operations;
using SkynetDispatch.Server.Services.Simulation;

namespace SkynetDispatch.Server.Controllers;

[Route("api/simulation")]
[AuthorizeRole(UserRole.Dispatcher, UserRole.Admin)]
public class SimulationController(WeatherService weather, DispatchService dispatch) : SkynetController
{
    [HttpPost("hazard")]
    public async Task<IActionResult> SpawnHazard(SpawnHazardRequest request) =>
        From(await weather.ReportManualAsync(request));

    [HttpPost("event")]
    public async Task<IActionResult> TriggerEvent(TriggerEventRequest request) =>
        From(await dispatch.TriggerEventAsync(request));
}
