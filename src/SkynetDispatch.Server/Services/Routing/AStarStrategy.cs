using SkynetDispatch.Server.Domain.Entities;

namespace SkynetDispatch.Server.Services.Routing;

public class AStarStrategy : IRoutingStrategy
{
    private const double FallbackPenaltyFactor = 8.0;

    public string AlgorithmName => "AStar";

    public Route FindRoute(Airport from, Airport to, IReadOnlyList<Hazard> activeHazards)
    {
        var graph = new RoutingGraph(from.Point, to.Point, activeHazards);
        var order = Search(graph, avoidHazards: true) ?? Search(graph, avoidHazards: false);
        return graph.ToRoute(from, to, order ?? new List<int> { RoutingGraph.Source, RoutingGraph.Target });
    }

    private static IReadOnlyList<int>? Search(RoutingGraph graph, bool avoidHazards)
    {
        int n = graph.Count;
        var best = new double[n];
        var previous = new int[n];
        var closed = new bool[n];
        Array.Fill(best, double.PositiveInfinity);
        Array.Fill(previous, -1);

        var open = new PriorityQueue<int, double>();
        best[RoutingGraph.Source] = 0;
        open.Enqueue(RoutingGraph.Source, graph.Distance(RoutingGraph.Source, RoutingGraph.Target));

        while (open.TryDequeue(out int u, out _))
        {
            if (closed[u]) continue;
            closed[u] = true;
            if (u == RoutingGraph.Target) return graph.Trace(previous);

            for (int v = 0; v < n; v++)
            {
                if (closed[v] || v == u) continue;
                double exposure = graph.Exposure(u, v);
                if (avoidHazards && exposure > 0) continue;

                double weight = graph.Distance(u, v) * (1 + (avoidHazards ? 0 : FallbackPenaltyFactor * exposure));
                if (best[u] + weight < best[v])
                {
                    best[v] = best[u] + weight;
                    previous[v] = u;
                    open.Enqueue(v, best[v] + graph.Distance(v, RoutingGraph.Target));
                }
            }
        }
        return null;
    }
}
