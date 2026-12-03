using SkynetDispatch.Server.Domain.Enums;

namespace SkynetDispatch.Server.Domain.Entities;

public class HazardAlert
{
    public int AlertId { get; set; }
    public int HazardId { get; set; }
    public Hazard Hazard { get; set; } = null!;
    public int FlightId { get; set; }
    public DateTime RaisedAt { get; set; } = DateTime.UtcNow;
    public bool Acknowledged { get; set; }
    public HazardDecision Decision { get; set; } = HazardDecision.None;
}
