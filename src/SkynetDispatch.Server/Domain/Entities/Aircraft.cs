using SkynetDispatch.Server.Domain.Enums;

namespace SkynetDispatch.Server.Domain.Entities;

public class Aircraft
{
    public int AircraftId { get; set; }
    public string Registration { get; set; } = "";
    public string Model { get; set; } = "";
    public int Capacity { get; set; }
    public double RangeKm { get; set; }
    public AircraftStatus Status { get; set; } = AircraftStatus.Available;
}
