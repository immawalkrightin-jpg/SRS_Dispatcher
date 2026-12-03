using SkynetDispatch.Server.Domain.Enums;

namespace SkynetDispatch.Server.Domain.Entities;

public class RouteProposal
{
    public int ProposalId { get; set; }
    public int FlightId { get; set; }
    public int? EventId { get; set; }
    public int ProposedBy { get; set; }
    public ProposalKind Kind { get; set; }
    public int NewRouteId { get; set; }
    public Route NewRoute { get; set; } = null!;
    public string? AlgorithmLabel { get; set; }
    public double EstDelayMin { get; set; }
    public double EstCost { get; set; }
    public ProposalStatus Status { get; set; } = ProposalStatus.Sent;
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public int? DecidedBy { get; set; }
    public DateTime? DecidedAt { get; set; }
}
