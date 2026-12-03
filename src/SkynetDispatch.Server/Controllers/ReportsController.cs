using Microsoft.AspNetCore.Mvc;
using SkynetDispatch.Server.Domain.Enums;
using SkynetDispatch.Server.Infrastructure.Security;
using SkynetDispatch.Server.Services.Operations;

namespace SkynetDispatch.Server.Controllers;

[Route("api/reports")]
[AuthorizeRole(UserRole.Manager, UserRole.Admin)]
public class ReportsController(AuditService audit) : SkynetController
{
    [HttpGet("summary")]
    public async Task<IActionResult> Summary(
        [FromQuery] DateTime? from,
        [FromQuery] DateTime? to,
        [FromQuery] int? dispatcherId,
        [FromQuery] int? flightId) =>
        Ok(await audit.SummaryAsync(from, to, dispatcherId, flightId));
}
