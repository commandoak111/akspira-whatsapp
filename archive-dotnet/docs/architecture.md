# Architecture (Day 1-2)
Angular SPA -> .NET 8 Web API (JWT, roles Owner/Admin/Agent/Viewer) -> PostgreSQL.
SignalR InboxHub groups per project. Hangfire (Postgres storage): BroadcastJob, ReminderJob (5-min recurring), WebhookRetryJob.
Meta Cloud API: webhook verify (hub.challenge) + X-Hub-Signature-256 HMAC, inbound persist, flow reply, status callbacks update Message.Status + wallet debit.
Isolation: JWT project_id claim (Owner may override via X-Project-Id), EF global query filters, SignalR group check, unique (project_id, wa_id).
Rules: 24h service window (template outside), STOP opt-out immediate, opted-in only broadcasts, per-WABA rate limits, encrypted per-project Meta tokens (Data Protection / KMS), audit log next stage.
Packages: Starter Rs.2,500 reply-only, Growth Rs.4,999 booking/reminder/review, Premium Rs.7,999 repeat sales. Meta message actuals separate.
