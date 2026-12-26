using Akspira.WhatsApp.Api.Auth;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
namespace Akspira.WhatsApp.Api.Controllers;
[ApiController, Route("api/projects"), Authorize]
public sealed class ProjectsController(ITenantContext tenant) : ControllerBase
{
    [HttpGet("current")] public IActionResult Current() => Ok(new { projectId = tenant.ProjectId, role = tenant.Role });
    // Owner-only client/project CRUD + WABA onboarding endpoints: next stage.
}
