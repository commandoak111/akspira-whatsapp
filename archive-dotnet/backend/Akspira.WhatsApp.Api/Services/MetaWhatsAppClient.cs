namespace Akspira.WhatsApp.Api.Services;
public interface IMetaWhatsAppClient
{
    Task<string> SendTextAsync(string phoneNumberId, string toWaId, string body, CancellationToken ct);
    Task<string> SendTemplateAsync(string phoneNumberId, string toWaId, string template, string lang, string[] parameters, CancellationToken ct);
}
/// Mock implementation for Day1-2: logs and returns fake id. Replace body with Graph API POST
/// https://graph.facebook.com/{version}/{phoneNumberId}/messages using encrypted per-project token.
public sealed class MetaWhatsAppClient(ILogger<MetaWhatsAppClient> log) : IMetaWhatsAppClient
{
    public Task<string> SendTextAsync(string phoneNumberId, string toWaId, string body, CancellationToken ct)
    { log.LogInformation("[MOCK SEND] to {To}: {Body}", toWaId, body); return Task.FromResult($"mock-{Guid.NewGuid():N}"); }
    public Task<string> SendTemplateAsync(string phoneNumberId, string toWaId, string template, string lang, string[] parameters, CancellationToken ct)
    { log.LogInformation("[MOCK TEMPLATE] {Template} to {To}", template, toWaId); return Task.FromResult($"mock-{Guid.NewGuid():N}"); }
}
