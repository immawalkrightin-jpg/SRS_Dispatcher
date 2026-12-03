using SkynetDispatch.Server.Domain.Entities;

namespace SkynetDispatch.Server.Services.Operations;

public static class Views
{
    public static object HazardView(Hazard h) => new
    {
        hazardId = h.HazardId,
        type = h.Type.ToString(),
        lat = h.Latitude,
        lon = h.Longitude,
        radiusKm = h.RadiusKm,
        severity = h.Severity,
        startTime = h.StartTime,
        endTime = h.EndTime
    };

    public static object AlertView(HazardAlert a, Hazard h, string callsign) => new
    {
        alertId = a.AlertId,
        flightId = a.FlightId,
        callsign,
        raisedAt = a.RaisedAt,
        acknowledged = a.Acknowledged,
        decision = a.Decision.ToString(),
        hazard = HazardView(h)
    };

    public static object EventView(FlightEvent e, string callsign) => new
    {
        eventId = e.EventId,
        flightId = e.FlightId,
        callsign,
        type = e.Type.ToString(),
        severity = e.Severity,
        occurredAt = e.OccurredAt,
        status = e.Status.ToString()
    };

    public static object ProposalView(RouteProposal p) => new
    {
        proposalId = p.ProposalId,
        flightId = p.FlightId,
        eventId = p.EventId,
        kind = p.Kind.ToString(),
        algorithm = p.AlgorithmLabel,
        estDelayMin = Math.Round(p.EstDelayMin, 1),
        estCost = Math.Round(p.EstCost),
        status = p.Status.ToString(),
        proposedBy = p.ProposedBy,
        decidedBy = p.DecidedBy,
        newRouteId = p.NewRouteId,
        createdAt = p.CreatedAt,
        waypoints = p.NewRoute?.Waypoints.OrderBy(w => w.Seq).Select(w => new { lat = w.Latitude, lon = w.Longitude }).ToList()
    };

    public static object MessageView(Message m, string senderName) => new
    {
        messageId = m.MessageId,
        flightId = m.FlightId,
        senderId = m.SenderId,
        senderName,
        receiverId = m.ReceiverId,
        type = m.Type.ToString(),
        content = m.Content,
        sentAt = m.SentAt
    };
}
