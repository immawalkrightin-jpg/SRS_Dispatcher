using SkynetDispatch.Server.Domain.Entities;

namespace SkynetDispatch.Server.Services.Routing;

public interface IRoutingStrategy
{
    string AlgorithmName { get; }

    Route FindRoute(Airport from, Airport to, IReadOnlyList<Hazard> activeHazards);
}
