# Staging Ops Notes — Backup, Sleep & Free-Tier Limits

Quick operational notes for the free staging stack (Render API + Neon
Postgres + Upstash Redis + Cloudflare Pages web), written 2026-12-28.
Provider free-tier quotas change often: anything marked **check dashboard**
is deliberately not stated as an exact number — verify in the provider
console before relying on it. Companion docs: `backup-restore.md` (full
backup/restore runbook), `staging-runbook.md`, `env-checklist.md`.

## Render (API) — sleep is the big one

- **Free tier sleeps after ~15 minutes idle** (known). First request after
  sleep waits for wake-up (~30–60s typical). Affects: Meta webhook verify
  (can time out — wake `/health` first, see `meta-webhook-setup.md`), first
  client-demo load, first inbound WhatsApp event after idle (Meta retries
  failed deliveries and our message-id dedupe makes retries safe, so this
  delays rather than loses messages).
- Free-tier monthly hours / bandwidth / build minutes: **check dashboard**
  (Render → service → Metrics / billing). One always-used service can
  exhaust free hours before month-end — check usage weekly while staging
  is the demo environment.
- Ephemeral filesystem: anything written to local disk is lost on
  restart/redeploy. Media storage defaults to in-memory — uploaded media
  does not survive restarts until S3-compatible storage is configured
  (`STORAGE_PROVIDER=s3`, see `env-checklist.md`).
- **Upgrade trigger:** first paying client goes live, OR webhook/demo
  wake-up delays embarrass us twice. A sleeping webhook endpoint is fine
  for staging, not for a client's customers. Move to a paid always-on
  instance (confirm current price in dashboard before committing).

## Neon (Postgres) — backups are not automatic safety

- Free-tier storage size, compute hours, and **point-in-time restore
  window**: **check dashboard** (Neon project → Settings / Branches /
  Restore). Do not assume PITR covers more than a short window on free —
  verify the actual retention before telling anyone data is recoverable.
- **Manual export reminder:** before every migration/deploy and at least
  weekly while real demo/client data exists, take a logical dump and keep
  it off-host (encrypted), per `backup-restore.md`:
  `pg_dump "$DATABASE_URL" -Fc -f akspira-$(date +%F-%H%M).dump`
  Keep 7 daily + 4 weekly. A dump you've never restored is a hope, not a
  backup — run the restore drill in `backup-restore.md` on a scratch
  database before the first client.
- Secrets are part of the backup: losing `TOKEN_ENCRYPTION_KEY` makes
  stored client Meta tokens unrecoverable (clients must re-run Embedded
  Signup); losing `JWT_SECRET` logs everyone out. Keep them in a password
  manager, never in git or chat.
- **Upgrade triggers:** storage/compute approaching the free cap (dashboard
  usage), needing a longer PITR window for a paying client, or needing
  branching for safe migration rehearsals.

## Upstash (Redis / BullMQ queues)

- Free-tier command quota, storage, and connection limits: **check
  dashboard** (Upstash console → database → Usage). Queue polling and
  campaign pacing consume commands continuously — watch usage after the
  first real campaign, not before.
- Redis here is a queue, not a store of record: campaign recipients and
  bookings live in Postgres, so a flushed Redis loses in-flight jobs, not
  business data. After any Redis outage/flush, check failed/stuck jobs
  (`GET /jobs/failed`) and campaign recipient states before resending —
  never blindly re-run a campaign (double-send risk to customers).
- **Upgrade triggers:** command quota warnings, campaign volume growing
  (broadcast pacing is rate-limited in app config too —
  `BROADCAST_RATE_PER_MINUTE`), or needing persistence guarantees for
  scheduled reminders at client scale.

## Cloudflare Pages (web)

- Static hosting; free-tier build/request limits: **check dashboard**.
  Main operational risk is config, not quota: the web build must point at
  the right API base URL, and API `CORS_ORIGINS` must list the web origin
  (production guard refuses empty CORS). After any domain change, update
  both and re-test login + webhook (see `meta-webhook-setup.md`).

## Weekly 5-minute ops check (while on free tiers)

1. `GET /health` and `GET /ready` on the API — note wake-up time.
2. Render usage (hours), Neon usage (storage/compute), Upstash usage
   (commands) — screenshot or note percentages; act at ~70%, not 100%.
3. Latest manual `pg_dump` exists, is off-host, and is < 7 days old.
4. Failed jobs queue empty or understood (`GET /jobs/failed`).
5. No demo/test residue visible in the tenant you'd show a client.

## When to stop being free (summary)

First paying client live on a real number → paid always-on API first
(webhook reliability), then database PITR/backup tier that matches the
promise made to that client, then Redis if quota pressure appears.
Confirm every price in the provider dashboard at purchase time; this doc
intentionally quotes none.
