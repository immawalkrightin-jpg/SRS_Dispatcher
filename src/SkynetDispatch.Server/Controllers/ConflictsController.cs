using Microsoft.AspNetCore.Mvc;
using SkynetDispatch.Server.Domain.Enums;
using SkynetDispatch.Server.Infrastructure.Security;
using SkynetDispatch.Server.Services.Operations;
using SkynetDispatch.Server.Services.Simulation;

namespace SkynetDispatch.Server.Controllers;

/// <summary>Separation conflicts: current state plus the two explicit dispatcher actions (hold, resume).</summary>
[Route("api/conflicts")]
[AuthorizeRole(UserRole.Dispatcher, UserRole.Admin)]
public class ConflictsController(ConflictMonitor monitor, AuditService audit) : SkynetController
{
    [HttpGet]
    public IActionResult List() => Ok(monitor.Snapshot());

    [HttpPost("{conflictId:int}/hold/{flightId:int}")]
    public async Task<IActionResult> Hold(int conflictId, int flightId)
    {
        var result = await monitor.HoldAsync(conflictId, flightId);
        if (result.Code == 200) await audit.LogAsync(CurrentUser.UserId, flightId, "Conflict.Hold", $"conflict {conflictId}, dispatcher action; route unchanged");
        return From(result);
    }

    [HttpPost("release/{flightId:int}")]
    public async Task<IActionResult> Release(int flightId)
    {
        var result = await monitor.ReleaseAsync(flightId);
        if (result.Code == 200) await audit.LogAsync(CurrentUser.UserId, flightId, "Conflict.HoldReleased", "dispatcher action");
        return From(result);
    }
}
