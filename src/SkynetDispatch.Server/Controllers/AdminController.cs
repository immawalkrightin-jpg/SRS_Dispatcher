using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using SkynetDispatch.Server.Domain.Entities;
using SkynetDispatch.Server.Domain.Enums;
using SkynetDispatch.Server.Infrastructure.Data;
using SkynetDispatch.Server.Infrastructure.Security;
using SkynetDispatch.Server.Services.Operations;

namespace SkynetDispatch.Server.Controllers;

[Route("api/admin")]
[AuthorizeRole(UserRole.Admin)]
public class AdminController(SkynetDbContext db, PasswordHasher hasher, AuditService audit) : SkynetController
{
    [HttpGet("users")]
    public async Task<IActionResult> Users() =>
        Ok(await db.Users.AsNoTracking().OrderBy(u => u.UserId)
            .Select(u => new { u.UserId, u.Username, u.FullName, u.Role, u.IsOnline }).ToListAsync());

    [HttpPost("users")]
    public async Task<IActionResult> CreateUser(UserRequest request)
    {
        if (string.IsNullOrWhiteSpace(request.Password)) return BadRequest(new { error = "Password is required" });
        if (await db.Users.AnyAsync(u => u.Username == request.Username)) return Conflict(new { error = "Username already exists" });

        var user = new User
        {
            Username = request.Username.Trim(),
            PasswordHash = hasher.Hash(request.Password),
            FullName = request.FullName.Trim(),
            Role = request.Role
        };
        db.Users.Add(user);
        await db.SaveChangesAsync();
        await audit.LogAsync(CurrentUser.UserId, null, "User.Created", user.Username);
        return Ok(new { user.UserId });
    }

    [HttpPut("users/{id:int}")]
    public async Task<IActionResult> UpdateUser(int id, UserRequest request)
    {
        var user = await db.Users.FindAsync(id);
        if (user == null) return NotFound(new { error = "User not found" });
        if (await db.Users.AnyAsync(u => u.Username == request.Username && u.UserId != id)) return Conflict(new { error = "Username already exists" });

        user.Username = request.Username.Trim();
        user.FullName = request.FullName.Trim();
        user.Role = request.Role;
        if (!string.IsNullOrWhiteSpace(request.Password)) user.PasswordHash = hasher.Hash(request.Password);
        await db.SaveChangesAsync();
        await audit.LogAsync(CurrentUser.UserId, null, "User.Updated", user.Username);
        return Ok(new { user.UserId });
    }

    [HttpDelete("users/{id:int}")]
    public async Task<IActionResult> DeleteUser(int id)
    {
        if (id == CurrentUser.UserId) return Conflict(new { error = "You cannot delete your own account" });
        var user = await db.Users.FindAsync(id);
        if (user == null) return NotFound(new { error = "User not found" });
        return await RemoveAsync(user, "User.Deleted", user.Username);
    }

    [HttpGet("airports")]
    public async Task<IActionResult> Airports() =>
        Ok(await db.Airports.AsNoTracking().OrderBy(a => a.Code).ToListAsync());

    [HttpPost("airports")]
    public async Task<IActionResult> CreateAirport(AirportRequest request)
    {
        string code = request.Code.Trim().ToUpperInvariant();
        if (await db.Airports.AnyAsync(a => a.Code == code)) return Conflict(new { error = "Airport code already exists" });

        var airport = new Airport();
        Apply(airport, request, code);
        db.Airports.Add(airport);
        await db.SaveChangesAsync();
        await audit.LogAsync(CurrentUser.UserId, null, "Airport.Created", code);
        return Ok(new { airport.AirportId });
    }

    [HttpPut("airports/{id:int}")]
    public async Task<IActionResult> UpdateAirport(int id, AirportRequest request)
    {
        var airport = await db.Airports.FindAsync(id);
        if (airport == null) return NotFound(new { error = "Airport not found" });
        string code = request.Code.Trim().ToUpperInvariant();
        if (await db.Airports.AnyAsync(a => a.Code == code && a.AirportId != id)) return Conflict(new { error = "Airport code already exists" });

        Apply(airport, request, code);
        await db.SaveChangesAsync();
        await audit.LogAsync(CurrentUser.UserId, null, "Airport.Updated", code);
        return Ok(new { airport.AirportId });
    }

    [HttpDelete("airports/{id:int}")]
    public async Task<IActionResult> DeleteAirport(int id)
    {
        var airport = await db.Airports.FindAsync(id);
        if (airport == null) return NotFound(new { error = "Airport not found" });
        return await RemoveAsync(airport, "Airport.Deleted", airport.Code);
    }

    [HttpGet("aircraft")]
    public async Task<IActionResult> AircraftList() =>
        Ok(await db.Aircraft.AsNoTracking().OrderBy(a => a.Registration).ToListAsync());

    [HttpPost("aircraft")]
    public async Task<IActionResult> CreateAircraft(AircraftRequest request)
    {
        string registration = request.Registration.Trim().ToUpperInvariant();
        if (await db.Aircraft.AnyAsync(a => a.Registration == registration)) return Conflict(new { error = "Registration already exists" });

        var aircraft = new Aircraft();
        Apply(aircraft, request, registration);
        db.Aircraft.Add(aircraft);
        await db.SaveChangesAsync();
        await audit.LogAsync(CurrentUser.UserId, null, "Aircraft.Created", registration);
        return Ok(new { aircraft.AircraftId });
    }

    [HttpPut("aircraft/{id:int}")]
    public async Task<IActionResult> UpdateAircraft(int id, AircraftRequest request)
    {
        var aircraft = await db.Aircraft.FindAsync(id);
        if (aircraft == null) return NotFound(new { error = "Aircraft not found" });
        string registration = request.Registration.Trim().ToUpperInvariant();
        if (await db.Aircraft.AnyAsync(a => a.Registration == registration && a.AircraftId != id)) return Conflict(new { error = "Registration already exists" });

        Apply(aircraft, request, registration);
        await db.SaveChangesAsync();
        await audit.LogAsync(CurrentUser.UserId, null, "Aircraft.Updated", registration);
        return Ok(new { aircraft.AircraftId });
    }

    [HttpDelete("aircraft/{id:int}")]
    public async Task<IActionResult> DeleteAircraft(int id)
    {
        var aircraft = await db.Aircraft.FindAsync(id);
        if (aircraft == null) return NotFound(new { error = "Aircraft not found" });
        return await RemoveAsync(aircraft, "Aircraft.Deleted", aircraft.Registration);
    }

    private static void Apply(Airport airport, AirportRequest request, string code)
    {
        airport.Code = code;
        airport.Name = request.Name.Trim();
        airport.Country = request.Country.Trim();
        airport.Latitude = request.Latitude;
        airport.Longitude = request.Longitude;
        airport.IsAlternate = request.IsAlternate;
        airport.Status = request.Status;
    }

    private static void Apply(Aircraft aircraft, AircraftRequest request, string registration)
    {
        aircraft.Registration = registration;
        aircraft.Model = request.Model.Trim();
        aircraft.Capacity = request.Capacity;
        aircraft.RangeKm = request.RangeKm;
        aircraft.Status = request.Status;
    }

    private async Task<IActionResult> RemoveAsync(object entity, string action, string details)
    {
        db.Remove(entity);
        try
        {
            await db.SaveChangesAsync();
        }
        catch (DbUpdateException)
        {
            db.ChangeTracker.Clear();
            return Conflict(new { error = "The record is referenced by other data and cannot be deleted" });
        }
        await audit.LogAsync(CurrentUser.UserId, null, action, details);
        return Ok();
    }
}
