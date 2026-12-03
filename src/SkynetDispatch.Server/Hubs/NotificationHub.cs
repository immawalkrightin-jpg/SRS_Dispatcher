using Microsoft.AspNetCore.SignalR;
using SkynetDispatch.Server.Services.Operations;

namespace SkynetDispatch.Server.Hubs;

public class NotificationHub(AuthService auth) : Hub
{
    public override async Task OnConnectedAsync()
    {
        string token = Context.GetHttpContext()?.Request.Query["access_token"].ToString() ?? "";
        var user = await auth.ResolveAsync(token);
        if (user == null)
        {
            Context.Abort();
            return;
        }

        await Groups.AddToGroupAsync(Context.ConnectionId, "role:" + user.Role);
        await Groups.AddToGroupAsync(Context.ConnectionId, "user:" + user.UserId);
        await base.OnConnectedAsync();
    }
}
