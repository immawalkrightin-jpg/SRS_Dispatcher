using SkynetDispatch.Server.Domain.Enums;

namespace SkynetDispatch.Server.Domain.Entities;

public class Airport
{
    public int AirportId { get; set; }
    public string Code { get; set; } = "";
    public string Name { get; set; } = "";
    public string Country { get; set; } = "";
    public double Latitude { get; set; }
    public double Longitude { get; set; }
    public bool IsAlternate { get; set; }
    public AirportStatus Status { get; set; } = AirportStatus.Open;

    public GeoPoint Point => new(Latitude, Longitude);
}
