using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using SkynetDispatch.Server.Domain.Enums;
using SkynetDispatch.Server.Services.Operations;

namespace SkynetDispatch.Server.Infrastructure.Security;

[AttributeUsage(AttributeTargets.Class | AttributeTargets.Method)]
public sealed class AuthorizeRoleAttribute : Attribute, IAsyncActionFilter
{
    public const string SessionHeader = "X-Session";
    public const string UserItem = "CurrentUser";

    private readonly UserRole[] _roles;

    public AuthorizeRoleAttribute(params UserRole[] roles) => _roles = roles;

    public async Task OnActionExecutionAsync(ActionExecutingContext context, ActionExecutionDelegate next)
    {
        string token = context.HttpContext.Request.Headers[SessionHeader].ToString();
        var auth = context.HttpContext.RequestServices.GetRequiredService<AuthService>();
        var user = await auth.ResolveAsync(token);

        if (user == null)
        {
            context.Result = new UnauthorizedObjectResult(new { error = "Not signed in" });
            return;
        }

        if (_roles.Length > 0 && !_roles.Contains(user.Role))
        {
            context.Result = new ObjectResult(new { error = "Forbidden for this role" }) { StatusCode = 403 };
            return;
        }

        context.HttpContext.Items[UserItem] = user;
        await next();
    }
}
