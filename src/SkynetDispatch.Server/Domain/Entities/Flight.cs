using SkynetDispatch.Server.Domain.Enums;

namespace SkynetDispatch.Server.Domain.Entities;

public class Flight
{
    public int FlightId { get; set; }
    public string Callsign { get; set; } = "";
    public int AircraftId { get; set; }
    public Aircraft Aircraft { get; set; } = null!;
    public int RouteId { get; set; }
    public Route Route { get; set; } = null!;
    public int? PilotId { get; set; }
    public User? Pilot { get; set; }
    public int DispatcherId { get; set; }
    public User Dispatcher { get; set; } = null!;
    public FlightStatus Status { get; set; } = FlightStatus.Scheduled;
    public DateTime DepartureTime { get; set; } = DateTime.UtcNow;
    public DateTime? EstArrivalTime { get; set; }
    public bool IsSimulated { get; set; }
    public double Progress { get; set; }
    public Briefing? Briefing { get; set; }
    public List<PriorityPassenger> Passengers { get; set; } = new();
}
