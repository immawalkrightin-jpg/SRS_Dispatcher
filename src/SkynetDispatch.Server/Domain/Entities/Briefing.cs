namespace SkynetDispatch.Server.Domain.Entities;

public class Briefing
{
    public int BriefingId { get; set; }
    public int FlightId { get; set; }
    public double HeadingDeg { get; set; }
    public double AltitudeFt { get; set; }
    public double SpeedKts { get; set; }
    public string? Notes { get; set; }
    public DateTime SubmittedAt { get; set; } = DateTime.UtcNow;
}
