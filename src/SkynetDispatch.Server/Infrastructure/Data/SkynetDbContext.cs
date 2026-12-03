using Microsoft.EntityFrameworkCore;
using SkynetDispatch.Server.Domain.Entities;

namespace SkynetDispatch.Server.Infrastructure.Data;

public class SkynetDbContext : DbContext
{
    public SkynetDbContext(DbContextOptions<SkynetDbContext> options) : base(options) { }

    public DbSet<User> Users => Set<User>();
    public DbSet<Session> Sessions => Set<Session>();
    public DbSet<Airport> Airports => Set<Airport>();
    public DbSet<Aircraft> Aircraft => Set<Aircraft>();
    public DbSet<Route> Routes => Set<Route>();
    public DbSet<Waypoint> Waypoints => Set<Waypoint>();
    public DbSet<Flight> Flights => Set<Flight>();
    public DbSet<Briefing> Briefings => Set<Briefing>();
    public DbSet<PriorityPassenger> PriorityPassengers => Set<PriorityPassenger>();
    public DbSet<WeatherStation> WeatherStations => Set<WeatherStation>();
    public DbSet<Hazard> Hazards => Set<Hazard>();
    public DbSet<HazardAlert> HazardAlerts => Set<HazardAlert>();
    public DbSet<FlightEvent> FlightEvents => Set<FlightEvent>();
    public DbSet<RouteProposal> RouteProposals => Set<RouteProposal>();
    public DbSet<Message> Messages => Set<Message>();
    public DbSet<ActivityLog> ActivityLogs => Set<ActivityLog>();

    protected override void OnModelCreating(ModelBuilder b)
    {
        b.Entity<ActivityLog>().HasKey(x => x.LogId);
        b.Entity<PriorityPassenger>().HasKey(x => x.PassengerId);
        b.Entity<WeatherStation>().HasKey(x => x.StationId);
        b.Entity<HazardAlert>().HasKey(x => x.AlertId);
        b.Entity<FlightEvent>().HasKey(x => x.EventId);
        b.Entity<RouteProposal>().HasKey(x => x.ProposalId);

        b.Entity<User>().HasIndex(x => x.Username).IsUnique();
        b.Entity<Airport>().HasIndex(x => x.Code).IsUnique();
        b.Entity<Aircraft>().HasIndex(x => x.Registration).IsUnique();
        b.Entity<Flight>().HasIndex(x => x.Callsign).IsUnique();
        b.Entity<Session>().HasIndex(x => x.Token).IsUnique();

        b.Entity<Session>().HasOne(x => x.User).WithMany().HasForeignKey(x => x.UserId);

        b.Entity<Route>().HasOne(x => x.OriginAirport).WithMany().HasForeignKey(x => x.OriginAirportId);
        b.Entity<Route>().HasOne(x => x.DestAirport).WithMany().HasForeignKey(x => x.DestAirportId);
        b.Entity<Route>().HasMany(x => x.Waypoints).WithOne().HasForeignKey(x => x.RouteId);

        b.Entity<Flight>().HasOne(x => x.Aircraft).WithMany().HasForeignKey(x => x.AircraftId);
        b.Entity<Flight>().HasOne(x => x.Route).WithMany().HasForeignKey(x => x.RouteId);
        b.Entity<Flight>().HasOne(x => x.Pilot).WithMany().HasForeignKey(x => x.PilotId);
        b.Entity<Flight>().HasOne(x => x.Dispatcher).WithMany().HasForeignKey(x => x.DispatcherId);
        b.Entity<Flight>().HasOne(x => x.Briefing).WithOne().HasForeignKey<Briefing>(x => x.FlightId);
        b.Entity<Flight>().HasMany(x => x.Passengers).WithOne().HasForeignKey(x => x.FlightId);

        b.Entity<Hazard>().HasOne<WeatherStation>().WithMany().HasForeignKey(x => x.StationId);
        b.Entity<HazardAlert>().HasOne(x => x.Hazard).WithMany().HasForeignKey(x => x.HazardId);
        b.Entity<HazardAlert>().HasOne<Flight>().WithMany().HasForeignKey(x => x.FlightId);
        b.Entity<FlightEvent>().HasOne<Flight>().WithMany().HasForeignKey(x => x.FlightId);

        b.Entity<RouteProposal>().HasOne<Flight>().WithMany().HasForeignKey(x => x.FlightId);
        b.Entity<RouteProposal>().HasOne<FlightEvent>().WithMany().HasForeignKey(x => x.EventId);
        b.Entity<RouteProposal>().HasOne(x => x.NewRoute).WithMany().HasForeignKey(x => x.NewRouteId);
        b.Entity<RouteProposal>().HasOne<User>().WithMany().HasForeignKey(x => x.ProposedBy);
        b.Entity<RouteProposal>().HasOne<User>().WithMany().HasForeignKey(x => x.DecidedBy);

        b.Entity<Message>().HasOne<Flight>().WithMany().HasForeignKey(x => x.FlightId);
        b.Entity<Message>().HasOne<User>().WithMany().HasForeignKey(x => x.SenderId);
        b.Entity<Message>().HasOne<User>().WithMany().HasForeignKey(x => x.ReceiverId);

        b.Entity<ActivityLog>().HasOne<User>().WithMany().HasForeignKey(x => x.UserId);
        b.Entity<ActivityLog>().HasOne<Flight>().WithMany().HasForeignKey(x => x.FlightId);

        foreach (var fk in b.Model.GetEntityTypes().SelectMany(e => e.GetForeignKeys()))
        {
            fk.DeleteBehavior = fk.DeclaringEntityType.ClrType == typeof(Waypoint)
                ? DeleteBehavior.Cascade
                : DeleteBehavior.Restrict;
        }

        foreach (var property in b.Model.GetEntityTypes().SelectMany(e => e.GetProperties()))
        {
            var type = Nullable.GetUnderlyingType(property.ClrType) ?? property.ClrType;
            if (type.IsEnum) property.SetProviderClrType(typeof(string));
        }
    }
}
