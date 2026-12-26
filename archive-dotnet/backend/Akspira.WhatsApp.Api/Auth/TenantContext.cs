using System.Security.Claims;
namespace Akspira.WhatsApp.Api.Auth;

/// Multi-client isolation: every query MUST filter by ProjectId from JWT claim "project_id".
/// Owner role may pass X-Project-Id header to act on a client project; others are pinned to their claim.
public interface ITenantContext { Guid ProjectId { get; } Guid UserId { get; } string Role { get; } }
public sealed class TenantContext(IHttpContextAccessor accessor) : ITenantContext
{
    private ClaimsPrincipal User => accessor.HttpContext?.User ?? throw new InvalidOperationException("No HttpContext");
    public Guid UserId => Guid.Parse(User.FindFirstValue(ClaimTypes.NameIdentifier) ?? throw new UnauthorizedAccessException());
    public string Role => User.FindFirstValue(ClaimTypes.Role) ?? Roles.Viewer;
    public Guid ProjectId
    {
        get
        {
            if (Role == Roles.Owner &&
                accessor.HttpContext!.Request.Headers.TryGetValue("X-Project-Id", out var h) &&
                Guid.TryParse(h, out var pid)) return pid;
            return Guid.Parse(User.FindFirstValue("project_id") ?? throw new UnauthorizedAccessException("project_id claim missing"));
        }
    }
}
