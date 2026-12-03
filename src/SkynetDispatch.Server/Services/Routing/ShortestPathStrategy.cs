using SkynetDispatch.Server.Domain.Entities;

namespace SkynetDispatch.Server.Services.Routing;

public class ShortestPathStrategy : IRoutingStrategy
{
    public string AlgorithmName => "ShortestPath";

    public Route FindRoute(Airport from, Airport to, IReadOnlyList<Hazard> activeHazards)
    {
        var graph = new RoutingGraph(from.Point, to.Point, activeHazards);
        int n = graph.Count;
        var distance = new double[n];
        var previous = new int[n];
        var done = new bool[n];
        Array.Fill(distance, double.PositiveInfinity);
        Array.Fill(previous, -1);
        distance[RoutingGraph.Source] = 0;

        for (int step = 0; step < n; step++)
        {
            int u = -1;
            for (int i = 0; i < n; i++)
            {
                if (!done[i] && (u == -1 || distance[i] < distance[u])) u = i;
            }
            if (u == -1 || double.IsPositiveInfinity(distance[u])) break;
            done[u] = true;
            if (u == RoutingGraph.Target) break;

            for (int v = 0; v < n; v++)
            {
                if (done[v]) continue;
                double candidate = distance[u] + graph.Distance(u, v);
                if (candidate < distance[v])
                {
                    distance[v] = candidate;
                    previous[v] = u;
                }
            }
        }

        return graph.ToRoute(from, to, graph.Trace(previous));
    }
}
