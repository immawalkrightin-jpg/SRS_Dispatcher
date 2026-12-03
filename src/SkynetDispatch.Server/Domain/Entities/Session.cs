namespace SkynetDispatch.Server.Domain.Entities;

public class Session
{
    public int SessionId { get; set; }
    public int UserId { get; set; }
    public User User { get; set; } = null!;
    public string Token { get; set; } = "";
    public DateTime SignedInAt { get; set; } = DateTime.UtcNow;
    public DateTime? SignedOutAt { get; set; }
}
