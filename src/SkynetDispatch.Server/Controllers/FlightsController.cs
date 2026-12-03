using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using SkynetDispatch.Server.Domain.Enums;
using SkynetDispatch.Server.Infrastructure.Data;
using SkynetDispatch.Server.Infrastructure.Security;
using SkynetDispatch.Server.Services.Operations;
using SkynetDispatch.Server.Services.Simulation;

namespace SkynetDispatch.Server.Controllers;

[Route("api")]
[AuthorizeRole]
public class FlightsController(
    FlightService flights,
    DispatchService dispatch,
    WeatherService weather,
    AuthService auth,
    TelemetryService telemetry,
    SkynetDbContext db) : SkynetController
{
    [HttpGet("flights")]
    public async Task<IActionResult> List([FromQuery] bool all = false) =>
        Ok(await flights.ListAsync(CurrentUser, all));

    [HttpGet("flights/{id:int}")]
    public async Task<IActionResult> Detail(int id) =>
        From(await flights.GetDetailAsync(id, CurrentUser));

    [HttpPost("flights")]
    [AuthorizeRole(UserRole.Dispatcher)]
    public async Task<IActionResult> Create(CreateFlightRequest request) =>
        From(await flights.CreateAsync(request, CurrentUser.UserId));

    [HttpPost("flights/{id:int}/depart")]
    [AuthorizeRole(UserRole.Dispatcher)]
    public async Task<IActionResult> Depart(int id) =>
        From(await flights.DepartAsync(id, CurrentUser));

    [HttpPost("flights/{id:int}/briefing")]
    [AuthorizeRole(UserRole.Pilot)]
    public async Task<IActionResult> Briefing(int id, BriefingRequest request) =>
        From(await flights.SubmitBriefingAsync(id, CurrentUser, request));

    [HttpPost("flights/{id:int}/messages")]
    [AuthorizeRole(UserRole.Dispatcher, UserRole.Pilot)]
    public async Task<IActionResult> Message(int id, MessageRequest request) =>
        From(await flights.AddMessageAsync(id, CurrentUser, request.Content, request.Type));

    [HttpPost("flights/{id:int}/propose")]
    [AuthorizeRole(UserRole.Pilot)]
    public async Task<IActionResult> Propose(int id, RouteRequest request) =>
        From(await dispatch.PilotProposeAsync(id, CurrentUser, request));

    [HttpPost("flights/{id:int}/alerts/{alertId:int}/respond")]
    [AuthorizeRole(UserRole.Dispatcher)]
    public async Task<IActionResult> RespondToAlert(int id, int alertId, AlertDecisionRequest request) =>
        From(await dispatch.HandleAlertAsync(id, alertId, CurrentUser, request));

    [HttpPost("proposals/{id:int}/respond")]
    [AuthorizeRole(UserRole.Pilot)]
    public async Task<IActionResult> RespondToProposal(int id, RespondRequest request) =>
        From(await dispatch.PilotRespondAsync(id, CurrentUser, request));

    [HttpPost("proposals/{id:int}/decide")]
    [AuthorizeRole(UserRole.Dispatcher)]
    public async Task<IActionResult> Decide(int id, DecideRequest request) =>
        From(await dispatch.DecideAsync(id, CurrentUser, request));

    [HttpGet("events/{id:int}/options")]
    [AuthorizeRole(UserRole.Dispatcher)]
    public async Task<IActionResult> EventOptions(int id, [FromQuery] string? algorithm) =>
        From(await dispatch.GetOptionsAsync(id, algorithm));

    [HttpPost("events/{id:int}/send")]
    [AuthorizeRole(UserRole.Dispatcher)]
    public async Task<IActionResult> SendRoute(int id, RouteRequest request) =>
        From(await dispatch.SendForEventAsync(id, request, CurrentUser));

    [HttpPost("events/{id:int}/resolve")]
    [AuthorizeRole(UserRole.Dispatcher)]
    public async Task<IActionResult> ResolveEvent(int id) =>
        From(await dispatch.ResolveEventAsync(id, CurrentUser));

    [HttpGet("flights/{id:int}/telemetry")]
    [AuthorizeRole(UserRole.Dispatcher, UserRole.Admin)]
    public IActionResult Telemetry(int id)
    {
        var snapshot = telemetry.Snapshot(id);
        return snapshot == null ? NotFound(new { error = "Flight is not airborne" }) : Ok(snapshot);
    }

    [HttpGet("telemetry/suspects")]
    [AuthorizeRole(UserRole.Dispatcher, UserRole.Admin)]
    public IActionResult Suspects() => Ok(telemetry.Suspects());

    [HttpGet("hazards")]
    public async Task<IActionResult> Hazards() => Ok(await weather.ActiveAsync());

    [HttpGet("airports")]
    public async Task<IActionResult> Airports() =>
        Ok(await db.Airports.AsNoTracking().OrderBy(a => a.Code)
            .Select(a => new { a.AirportId, a.Code, a.Name, a.Country, a.Latitude, a.Longitude, a.IsAlternate, a.Status })
            .ToListAsync());

    [HttpGet("aircraft")]
    [AuthorizeRole(UserRole.Dispatcher)]
    public async Task<IActionResult> Aircraft() =>
        Ok(await db.Aircraft.AsNoTracking().Where(a => a.Status == AircraftStatus.Available).OrderBy(a => a.Registration)
            .Select(a => new { a.AircraftId, a.Registration, a.Model, a.Capacity, a.RangeKm }).ToListAsync());

    [HttpGet("pilots")]
    [AuthorizeRole(UserRole.Dispatcher)]
    public async Task<IActionResult> Pilots() =>
        Ok(await db.Users.AsNoTracking().Where(u => u.Role == UserRole.Pilot).OrderBy(u => u.FullName)
            .Select(u => new { u.UserId, u.FullName }).ToListAsync());

    [HttpGet("coworkers")]
    [AuthorizeRole(UserRole.Dispatcher)]
    public async Task<IActionResult> CoWorkers() => Ok(await auth.OnlineUsersAsync());
}
