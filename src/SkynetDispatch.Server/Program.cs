using System.Text.Json.Serialization;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.FileProviders;
using SkynetDispatch.Server.Hubs;
using SkynetDispatch.Server.Infrastructure.Data;
using SkynetDispatch.Server.Infrastructure.Security;
using SkynetDispatch.Server.Services.Operations;
using SkynetDispatch.Server.Services.Routing;
using SkynetDispatch.Server.Services.Simulation;

var builder = WebApplication.CreateBuilder(args);

builder.Logging.ClearProviders();
builder.Logging.AddConsole();

builder.Services.Configure<SimulationOptions>(builder.Configuration.GetSection("Simulation"));

builder.Services.AddDbContext<SkynetDbContext>(options =>
    options.UseSqlite(builder.Configuration.GetConnectionString("Skynet")));

builder.Services.AddControllers().AddJsonOptions(options =>
{
    options.JsonSerializerOptions.Converters.Add(new JsonStringEnumConverter());
    options.JsonSerializerOptions.ReferenceHandler = ReferenceHandler.IgnoreCycles;
});

builder.Services.AddSignalR();

builder.Services.AddSingleton<PasswordHasher>();
builder.Services.AddSingleton<FlightStateStore>();
builder.Services.AddSingleton<EventGenerator>();
builder.Services.AddSingleton<SimulationClock>();
builder.Services.AddSingleton<ClimateField>();
builder.Services.AddSingleton<FaultInjector>();
builder.Services.AddSingleton<TelemetryService>();
builder.Services.AddSingleton<ConflictMonitor>();
builder.Services.AddSingleton<Notifier>();

builder.Services.AddScoped<IRoutingStrategy, ShortestPathStrategy>();
builder.Services.AddScoped<IRoutingStrategy, BellmanFordStrategy>();
builder.Services.AddScoped<IRoutingStrategy, AStarStrategy>();
builder.Services.AddScoped<RoutingService>();

builder.Services.AddScoped<AuditService>();
builder.Services.AddScoped<AuthService>();
builder.Services.AddScoped<FlightService>();
builder.Services.AddScoped<DispatchService>();
builder.Services.AddScoped<WeatherService>();
builder.Services.AddScoped<PassengerNoticeService>();

builder.Services.AddHostedService<SimulationWorker>();

var app = builder.Build();

using (var scope = app.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<SkynetDbContext>();
    db.Database.EnsureCreated();
    db.Database.ExecuteSqlRaw("PRAGMA journal_mode=WAL;");
    DbSeeder.Seed(db, scope.ServiceProvider.GetRequiredService<PasswordHasher>());
}

app.UseDefaultFiles();
app.UseStaticFiles();

// The 3D assets live in the repository's models/ folder, outside wwwroot. They are served
// from /models so the browser loads them locally; .glb and .shp have no default content type.
var modelTypes = new FileExtensionContentTypeProvider();
modelTypes.Mappings[".glb"] = "model/gltf-binary";
modelTypes.Mappings[".shp"] = "application/octet-stream"; // populated-place points used for scenery cues
var modelsDirectory = FindModelsDirectory(app.Environment.ContentRootPath);
if (modelsDirectory is not null)
{
    app.UseStaticFiles(new StaticFileOptions
    {
        FileProvider = new PhysicalFileProvider(modelsDirectory),
        RequestPath = "/models",
        ContentTypeProvider = modelTypes
    });
}
else
{
    app.Logger.LogWarning("models/ folder not found; the 3D globe will fall back to the 2D map.");
}

var threeBundle = Path.Combine(app.Environment.ContentRootPath, "wwwroot", "js", "vendor", "three", "three.module.min.js");
if (!File.Exists(threeBundle))
{
    app.Logger.LogWarning("Local Three.js bundle not found; run npm install and npm run vendor in tools/vendor-three. The dispatcher stays on the 2D map until then.");
}

static string? FindModelsDirectory(string start)
{
    var directory = new DirectoryInfo(start);
    for (var depth = 0; directory is not null && depth < 5; depth++, directory = directory.Parent)
    {
        var candidate = Path.Combine(directory.FullName, "models");
        if (File.Exists(Path.Combine(candidate, "Trial to program earth surface", "earth_dispatcher.glb"))) return candidate;
    }
    return null;
}
app.MapControllers();
app.MapHub<NotificationHub>("/hubs/notifications");

app.Run();
