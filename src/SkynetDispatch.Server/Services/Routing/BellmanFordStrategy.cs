using SkynetDispatch.Server.Domain.Entities;

namespace SkynetDispatch.Server.Services.Routing;

public class BellmanFordStrategy : IRoutingStrategy
{
    private const double HazardPenaltyFactor = 3.0;

    public string AlgorithmName => "BellmanFord";

    public Route FindRoute(Airport from, Airport to, IReadOnlyList<Hazard> activeHazards)
    {
        var graph = new RoutingGraph(from.Point, to.Point, activeHazards);
        int n = graph.Count;
        var cost = new double[n];
        var previous = new int[n];
        Array.Fill(cost, double.PositiveInfinity);
        Array.Fill(previous, -1);
        cost[RoutingGraph.Source] = 0;

        for (int pass = 0; pass < n - 1; pass++)
        {
            bool changed = false;
            for (int u = 0; u < n; u++)
            {
                if (double.IsPositiveInfinity(cost[u])) continue;
                for (int v = 0; v < n; v++)
                {
                    if (u == v) continue;
                    double weight = graph.Distance(u, v) * (1 + HazardPenaltyFactor * graph.Exposure(u, v));
                    if (cost[u] + weight < cost[v] - 1e-9)
                    {
                        cost[v] = cost[u] + weight;
                        previous[v] = u;
                        changed = true;
                    }
                }
            }
            if (!changed) break;
        }

        return graph.ToRoute(from, to, graph.Trace(previous));
    }
}
