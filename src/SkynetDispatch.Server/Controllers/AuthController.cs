using Microsoft.AspNetCore.Mvc;
using SkynetDispatch.Server.Infrastructure.Security;
using SkynetDispatch.Server.Services.Operations;

namespace SkynetDispatch.Server.Controllers;

[Route("api/auth")]
public class AuthController(AuthService auth) : SkynetController
{
    [HttpPost("login")]
    public Task<IActionResult> Login(LoginRequest request) =>
        SignInAsync(request.Username, request.Password, request.Takeover);

    [HttpPost("session/takeover")]
    public Task<IActionResult> Takeover(LoginRequest request) =>
        SignInAsync(request.Username, request.Password, true);

    [HttpPost("logout")]
    [AuthorizeRole]
    public async Task<IActionResult> Logout()
    {
        await auth.LogoutAsync(Request.Headers[AuthorizeRoleAttribute.SessionHeader].ToString());
        return Ok();
    }

    [HttpGet("me")]
    [AuthorizeRole]
    public IActionResult Me() => Ok(AuthService.UserView(CurrentUser));

    private async Task<IActionResult> SignInAsync(string username, string password, bool takeover)
    {
        var result = await auth.LoginAsync(username, password, takeover);
        if (result.Success) return Ok(new { token = result.Token, user = AuthService.UserView(result.User!) });
        if (result.Conflict) return Conflict(new { conflict = true, error = result.Error });
        return Unauthorized(new { error = result.Error });
    }
}
