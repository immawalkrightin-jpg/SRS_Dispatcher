namespace SkynetDispatch.Server.Domain.Enums;

public enum UserRole { Admin, Dispatcher, Pilot, Manager }

public enum FlightStatus { Scheduled, Airborne, Holding, Landed }

public enum HazardType { Tornado, AirPocket, BirdMigration, Storm }

public enum HazardDecision { None, Continue, Hold, Reroute }

public enum EventType { MedicalEmergency, TechnicalFault, SevereWeather, PilotNonCompliance }

public enum EventStatus { Open, Resolved }

public enum ProposalKind { EmergencyRoute, HazardReroute, PilotProposal, Modification }

public enum ProposalStatus { Sent, Pending, Approved, Applied, Rejected, Superseded }

public enum MessageType { Notification, Feedback }

public enum PassengerCategory { Business, VIP, HeadOfState }

public enum AirportStatus { Open, Closed }

public enum AircraftStatus { Available, InUse, Maintenance }
