using Akspira.WhatsApp.Api.Auth;
using Akspira.WhatsApp.Api.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
namespace Akspira.WhatsApp.Api.Controllers;
[ApiController, Route("api/messages"), Authorize(Policy = "Staff")]
public sealed class MessagesController(ITenantContext tenant, IMetaWhatsAppClient meta) : ControllerBase
{
    public sealed record SendRequest(string ToWaId, string Body);
    [HttpPost("send")]
    public async Task<IActionResult> Send(SendRequest req, CancellationToken ct)
    {
        // TODO: check contact opt-in + 24h window (template required outside window), wallet balance, persist Message.
        var id = await meta.SendTextAsync("PHONE_NUMBER_ID_FROM_PROJECT", req.ToWaId, req.Body, ct);
        return Ok(new { projectId = tenant.ProjectId, metaMessageId = id, mock = true });
    }
}
