namespace SkynetDispatch.Server.Domain.Entities;

public class WeatherStation
{
    public int StationId { get; set; }
    public string Name { get; set; } = "";
    public double Latitude { get; set; }
    public double Longitude { get; set; }
}
