using SkynetDispatch.Server.Domain.Enums;

namespace SkynetDispatch.Server.Services.Operations;

public record LoginRequest(string Username, string Password, bool Takeover = false);

public record UserRequest(string Username, string? Password, string FullName, UserRole Role);

public record AirportRequest(string Code, string Name, string Country, double Latitude, double Longitude, bool IsAlternate, AirportStatus Status);

public record AircraftRequest(string Registration, string Model, int Capacity, double RangeKm, AircraftStatus Status);

public record CreateFlightRequest(string Callsign, int AircraftId, int? RouteId, int? OriginAirportId, int? DestAirportId, int? PilotId, DateTime? DepartureTime);

public record PassengerRequest(string Name, string Category, int ImportanceLevel, string? ConsequenceNote);

public record BriefingRequest(double HeadingDeg, double AltitudeFt, double SpeedKts, string? Notes, List<PassengerRequest>? Passengers);

public record MessageRequest(string Content, MessageType Type = MessageType.Notification);

public record AlertDecisionRequest(string Decision, string? Algorithm);

public record RouteRequest(int AirportId, string? Algorithm);

public record RespondRequest(string Action, int? AirportId, string? Algorithm, string? Message);

public record DecideRequest(bool Approve, string? Reason);

public record SpawnHazardRequest(HazardType Type, double Latitude, double Longitude, double RadiusKm, int Severity, int? DurationSec);

public record TriggerEventRequest(int FlightId, EventType Type, int Severity = 3);
