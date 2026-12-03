using System.Security.Cryptography;
using Microsoft.EntityFrameworkCore;
using SkynetDispatch.Server.Domain.Entities;
using SkynetDispatch.Server.Domain.Enums;
using SkynetDispatch.Server.Hubs;
using SkynetDispatch.Server.Infrastructure.Data;
using SkynetDispatch.Server.Infrastructure.Security;

namespace SkynetDispatch.Server.Services.Operations;

public record LoginResult(bool Success, bool Conflict, string? Error, string? Token, User? User);

public class AuthService(SkynetDbContext db, PasswordHasher hasher, AuditService audit, Notifier notifier)
{
    public static object UserView(User u) => new
    {
        userId = u.UserId,
        username = u.Username,
        fullName = u.FullName,
        role = u.Role.ToString()
    };

    public async Task<LoginResult> LoginAsync(string username, string password, bool takeover)
    {
        var user = await db.Users.FirstOrDefaultAsync(u => u.Username == username);
        if (user == null || !hasher.Verify(password, user.PasswordHash))
        {
            return new LoginResult(false, false, "Invalid username or password", null, null);
        }

        if (user.IsOnline)
        {
            if (!takeover)
            {
                return new LoginResult(false, true, "This account is already signed in. Terminate the previous session?", null, null);
            }

            var open = await db.Sessions.Where(s => s.UserId == user.UserId && s.SignedOutAt == null).ToListAsync();
            foreach (var s in open) s.SignedOutAt = DateTime.UtcNow;
            await notifier.ToUser(user.UserId, "SessionTerminated", new { reason = "Signed in from another location" });
        }

        var session = new Session
        {
            UserId = user.UserId,
            Token = Convert.ToHexString(RandomNumberGenerator.GetBytes(24))
        };
        db.Sessions.Add(session);
        user.IsOnline = true;
        await db.SaveChangesAsync();

        await audit.LogAsync(user.UserId, null, takeover ? "SignIn.Takeover" : "SignIn");
        await PublishOnlineAsync();
        return new LoginResult(true, false, null, session.Token, user);
    }

    public async Task LogoutAsync(string token)
    {
        var session = await db.Sessions.Include(s => s.User)
            .FirstOrDefaultAsync(s => s.Token == token && s.SignedOutAt == null);
        if (session == null) return;

        session.SignedOutAt = DateTime.UtcNow;
        bool otherOpen = await db.Sessions.AnyAsync(s => s.UserId == session.UserId && s.SignedOutAt == null && s.SessionId != session.SessionId);
        if (!otherOpen) session.User.IsOnline = false;
        await db.SaveChangesAsync();

        await audit.LogAsync(session.UserId, null, "SignOut");
        await PublishOnlineAsync();
    }

    public async Task<User?> ResolveAsync(string? token)
    {
        if (string.IsNullOrWhiteSpace(token)) return null;
        return await db.Sessions
            .Where(s => s.Token == token && s.SignedOutAt == null)
            .Select(s => s.User)
            .FirstOrDefaultAsync();
    }

    public async Task<List<object>> OnlineUsersAsync()
    {
        var users = await db.Users.AsNoTracking().Where(u => u.IsOnline).OrderBy(u => u.FullName).ToListAsync();
        return users.Select(u => (object)new { userId = u.UserId, fullName = u.FullName, role = u.Role.ToString() }).ToList();
    }

    private async Task PublishOnlineAsync()
    {
        await notifier.ToRole(UserRole.Dispatcher, "OnlineUsers", await OnlineUsersAsync());
    }
}
