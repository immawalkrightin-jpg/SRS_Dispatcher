using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using SkynetDispatch.Server.Domain.Entities;
using SkynetDispatch.Server.Domain.Enums;
using SkynetDispatch.Server.Hubs;
using SkynetDispatch.Server.Infrastructure.Data;

namespace SkynetDispatch.Server.Services.Operations;

public record PassengerNotice(
    int FlightId,
    string Callsign,
    string Passenger,
    string Category,
    int Importance,
    string Kind,
    double DelayMin,
    string Cause,
    string Text,
    DateTime IssuedAt);

public class PassengerNoticeService(SkynetDbContext db, Notifier notifier, AuditService audit)
{
    private static readonly JsonSerializerOptions WebJsonOptions = new(JsonSerializerDefaults.Web);
    public async Task GenerateAsync(Flight flight, double delayMin, string cause)
    {
        var passengers = await db.PriorityPassengers.AsNoTracking()
            .Where(p => p.FlightId == flight.FlightId)
            .OrderByDescending(p => p.ImportanceLevel)
            .ToListAsync();
        if (passengers.Count == 0) return;

        string destination = await db.Airports.AsNoTracking()
            .Where(a => a.AirportId == flight.Route.DestAirportId)
            .Select(a => a.Code)
            .FirstOrDefaultAsync() ?? "destination";

        foreach (var passenger in passengers)
        {
            string? kind = Classify(passenger, delayMin);
            if (kind == null) continue;

            var notice = new PassengerNotice(
                flight.FlightId,
                flight.Callsign,
                passenger.Name,
                passenger.Category.ToString(),
                passenger.ImportanceLevel,
                kind,
                Math.Round(delayMin, 1),
                cause,
                Compose(flight.Callsign, destination, passenger, kind, delayMin, cause),
                DateTime.UtcNow);

            await audit.LogAsync(null, flight.FlightId, "PassengerNotice", JsonSerializer.Serialize(notice, WebJsonOptions));
            await notifier.ToRole(UserRole.Dispatcher, "PassengerNotice", notice);
        }
    }

    private static string? Classify(PriorityPassenger passenger, double delayMin)
    {
        switch (passenger.Category)
        {
            case PassengerCategory.HeadOfState:
                return delayMin >= 5 ? "ProtocolBriefing" : null;
            case PassengerCategory.VIP:
                return delayMin >= 10 ? "FormalApology" : null;
            default:
                if (passenger.ImportanceLevel >= 3 && delayMin >= 20) return "FormalApology";
                if (passenger.ImportanceLevel >= 2 && delayMin >= 45) return "Explanation";
                return null;
        }
    }

    private static string Compose(string callsign, string destination, PriorityPassenger passenger, string kind, double delayMin, string cause)
    {
        string minutes = $"{Math.Round(delayMin)} minutes";
        string consequence = string.IsNullOrWhiteSpace(passenger.ConsequenceNote)
            ? ""
            : $" We understand this may affect: {passenger.ConsequenceNote.Trim().TrimEnd('.')}.";

        return kind switch
        {
            "ProtocolBriefing" =>
                $"Protocol office briefing for {passenger.Name}: flight {callsign} to {destination} will arrive about {minutes} later than planned because of {cause}.{consequence} The accompanying delegation should be informed before arrival.",
            "FormalApology" =>
                $"Dear {passenger.Name}, we sincerely apologise that flight {callsign} to {destination} is delayed by about {minutes} because of {cause}.{consequence} Our team will assist you on arrival.",
            _ =>
                $"Dear {passenger.Name}, flight {callsign} to {destination} will arrive about {minutes} later than scheduled because of {cause}.{consequence}"
        };
    }
}
