using Microsoft.AspNetCore.Mvc;
using SkynetDispatch.Server.Domain.Entities;
using SkynetDispatch.Server.Infrastructure.Security;
using SkynetDispatch.Server.Services.Operations;

namespace SkynetDispatch.Server.Controllers;

[ApiController]
public abstract class SkynetController : ControllerBase
{
    protected User CurrentUser => (User)HttpContext.Items[AuthorizeRoleAttribute.UserItem]!;

    protected IActionResult From(Result result) => StatusCode(result.Code, result.Body);
}
