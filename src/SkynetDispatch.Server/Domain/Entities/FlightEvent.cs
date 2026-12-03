using SkynetDispatch.Server.Domain.Enums;

namespace SkynetDispatch.Server.Domain.Entities;

public class FlightEvent
{
    public int EventId { get; set; }
    public int FlightId { get; set; }
    public EventType Type { get; set; }
    public int Severity { get; set; }
    public DateTime OccurredAt { get; set; } = DateTime.UtcNow;
    public EventStatus Status { get; set; } = EventStatus.Open;
}
