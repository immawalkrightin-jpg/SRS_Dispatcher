using Microsoft.AspNetCore.SignalR;
using SkynetDispatch.Server.Domain.Enums;

namespace SkynetDispatch.Server.Hubs;

public class Notifier(IHubContext<NotificationHub> hub)
{
    public Task ToAll(string method, object payload) =>
        hub.Clients.All.SendAsync(method, payload);

    public Task ToRole(UserRole role, string method, object payload) =>
        hub.Clients.Group("role:" + role).SendAsync(method, payload);

    /// <summary>Sends to every connection whose user has one of the given roles (a user has exactly one role, so nobody receives it twice).</summary>
    public Task ToRoles(string method, object payload, params UserRole[] roles) =>
        hub.Clients.Groups(roles.Select(role => "role:" + role).ToList()).SendAsync(method, payload);

    public Task ToUser(int? userId, string method, object payload) =>
        userId == null ? Task.CompletedTask : hub.Clients.Group("user:" + userId).SendAsync(method, payload);
}
