namespace SkynetDispatch.Server.Domain.Entities;

public class ActivityLog
{
    public int LogId { get; set; }
    public int? UserId { get; set; }
    public int? FlightId { get; set; }
    public string Action { get; set; } = "";
    public string? Details { get; set; }
    public DateTime LoggedAt { get; set; } = DateTime.UtcNow;
}
