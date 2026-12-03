using SkynetDispatch.Server.Domain.Enums;

namespace SkynetDispatch.Server.Domain.Entities;

public class PriorityPassenger
{
    public int PassengerId { get; set; }
    public int FlightId { get; set; }
    public string Name { get; set; } = "";
    public PassengerCategory Category { get; set; }
    public int ImportanceLevel { get; set; }
    public string? ConsequenceNote { get; set; }
}
