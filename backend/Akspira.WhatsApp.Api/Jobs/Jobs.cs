namespace Akspira.WhatsApp.Api.Jobs;
/// Hangfire job stubs. Enable Hangfire in Program.cs after Postgres configured.
/// Rules: broadcast only opted-in contacts, template category pricing, rate-limit per WABA tier,
/// retry with backoff, wallet debit on Meta 'sent' status, STOP opt-out honoured immediately.
public sealed class BroadcastJob { public Task SendCampaignAsync(Guid campaignId) => Task.CompletedTask; }
public sealed class ReminderJob { public Task SendDueRemindersAsync() => Task.CompletedTask; } // recurring: every 5 min
public sealed class WebhookRetryJob { public Task RetryFailedAsync() => Task.CompletedTask; }
