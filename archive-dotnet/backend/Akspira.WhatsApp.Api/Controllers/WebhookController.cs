using Akspira.WhatsApp.Api.Services;
using Microsoft.AspNetCore.Mvc;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
namespace Akspira.WhatsApp.Api.Controllers;
[ApiController, Route("webhook")]
public sealed class WebhookController(IConfiguration cfg, IFlowEngine flow, ILogger<WebhookController> log) : ControllerBase
{
    // Meta verification handshake: GET /webhook?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...
    [HttpGet]
    public IActionResult Verify([FromQuery(Name="hub.mode")] string? mode,
        [FromQuery(Name="hub.verify_token")] string? token,
        [FromQuery(Name="hub.challenge")] string? challenge)
        => mode == "subscribe" && token == cfg["Meta:VerifyToken"] ? Content(challenge ?? "") : Unauthorized();

    // Inbound messages + status callbacks. TODO production: resolve project by phone_number_id,
    // persist Contact/Message, enforce opt-out + 24h window, push SignalR InboxHub, enqueue flow reply.
    [HttpPost]
    public async Task<IActionResult> Receive()
    {
        using var reader = new StreamReader(Request.Body);
        var raw = await reader.ReadToEndAsync();
        if (!VerifySignature(raw)) return Unauthorized();
        log.LogInformation("Webhook payload received ({Bytes} bytes)", raw.Length);
        try
        {
            using var doc = JsonDocument.Parse(raw);
            var text = doc.RootElement
                .GetProperty("entry")[0].GetProperty("changes")[0].GetProperty("value")
                .GetProperty("messages")[0].GetProperty("text").GetProperty("body").GetString();
            var reply = text is null ? null : flow.MatchReply(text);
            log.LogInformation("Inbound '{Text}' -> reply '{Reply}' (mock, not sent)", text, reply);
        }
        catch (Exception ex) { log.LogDebug(ex, "Non-message webhook (status callback etc.)"); }
        return Ok();
    }
    private bool VerifySignature(string raw)
    {
        var secret = cfg["Meta:AppSecret"];
        if (string.IsNullOrEmpty(secret) || secret.StartsWith("CHANGE_ME")) return true; // dev stub only
        var header = Request.Headers["X-Hub-Signature-256"].ToString().Replace("sha256=", "");
        using var hmac = new HMACSHA256(Encoding.UTF8.GetBytes(secret));
        var hash = Convert.ToHexString(hmac.ComputeHash(Encoding.UTF8.GetBytes(raw))).ToLowerInvariant();
        return CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(hash), Encoding.UTF8.GetBytes(header));
    }
}
