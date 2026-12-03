using SkynetDispatch.Server.Domain.Enums;

namespace SkynetDispatch.Server.Domain.Entities;

public class Message
{
    public int MessageId { get; set; }
    public int FlightId { get; set; }
    public int SenderId { get; set; }
    public int? ReceiverId { get; set; }
    public MessageType Type { get; set; }
    public string Content { get; set; } = "";
    public DateTime SentAt { get; set; } = DateTime.UtcNow;
}
