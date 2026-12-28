# Monitoring & alerts (pre-Meta-approval, Team D 2026-12-29)

Goal: know within minutes if the API/web is down or not ready, without
paying for monitoring and without paging on every Render cold start.
No secrets are needed anywhere below — every check is a public,
unauthenticated GET.

## What to monitor

| Check | URL | Healthy | Means |
|---|---|---|---|
| API liveness | `GET https://akspira-whatsapp-api.onrender.com/health` | 200, `ok:true`, `version`, `uptimeSeconds` | Process is up. Small `uptimeSeconds` = just woke from sleep (or just restarted). |
| API readiness | `GET https://akspira-whatsapp-api.onrender.com/ready` | 200, `checks.store/queue` = `ok` (or `in-memory` locally) | Postgres + Redis reachable (each check bounded at 3s; a hung dependency answers `503 … down: timeout`, it does not hang the probe). |
| Legal page | `GET https://akspira-whatsapp.pages.dev/privacy` | 200 and body is the privacy page | Meta review surface stays reachable. |

`/health` deliberately does **not** check the database: liveness must
stay green during a DB outage so Render does not restart-loop a healthy
process. `/ready` is the dependency signal. Both send
`Cache-Control: no-store` and an `x-request-id` header; error responses
carry the same id as `requestId` in the body (the web UI shows a short
`ref xxxxxxxx` on 5xx) so a user report matches one `http.request` /
`http.internal_error` JSON log line on Render.

## Option 1 — hosted monitor (recommended, free tier is enough)

UptimeRobot / Better Stack / cron-job.org (pick one; owner creates the
account — no code change):

1. Monitor A: HTTPS GET `/health`, interval 5 min, alert after
   **2 consecutive failures**, timeout **60s** (a sleeping Render free
   instance needs up to ~a minute to wake; a 10s timeout will false-page
   on every cold start).
2. Monitor B: HTTPS GET `/ready`, interval 5 min, alert after
   2 consecutive failures / non-200, timeout 30s. A 503 here with
   `/health` green = database/queue problem, not an app crash.
3. Monitor C: HTTPS GET web `/privacy`, interval 15–30 min, keyword
   check for `Privacy` if the provider supports it (guards against an
   SPA-fallback 200 hiding a missing legal page).
4. Alerts to Karuna's email/WhatsApp-capable channel; re-alert every
   30 min until recovered; weekly uptime report on.

> **Keep-alive caution:** a 5-minute `/health` ping also keeps a Render
> free instance from sleeping. That is a side effect of monitoring, but
> deliberately pinging only to defeat free-tier sleep may breach
> Render's terms/fair-use — owner decision. The product no longer
> *needs* keep-alive: the web client shows a "Waking the server…"
> banner, waits up to 45s, retries idempotent GETs (bounded), and pings
> `/health` from the login screen while the user types. If keep-alive
> is a concern, use a 15–30 min interval and accept cold starts, or
> upgrade the Render instance when the first client pays.

## Option 2 — script check (cron / GitHub Actions / manual)

```bash
npm run uptime-check            # staging defaults, human output
node scripts/uptime-check.ts --json
node scripts/uptime-check.ts --api https://api.example --web https://web.example \
  --wake-budget-seconds 90
```

`scripts/uptime-check.ts` checks `/health` (retrying through the wake
budget, so "asleep" ≠ "down"), `/ready`, and web `/privacy`; prints
`UP (woke from sleep …)` when the first answer was slow or uptime is
tiny; exit 0 = up, 1 = down/not-ready, 2 = usage error. HTTPS is
required except localhost. Run it after every deploy and whenever a
client says "site not opening" before debugging anything else.

## Alert runbook (first 5 minutes)

1. Run `npm run uptime-check -- --json`. Note `version`,
   `uptimeSeconds`, and which check failed.
2. `/health` fails after the wake budget → Render dashboard: service
   status, latest deploy, logs (`api.started`, crash stack). Roll back
   the last deploy if it correlates (see `docs/smoke-test-and-rollback.md`).
3. `/health` ok, `/ready` 503 → read `checks`: `store=down[: timeout]`
   = Neon/Postgres (check Neon status, connection limits);
   `queue=down` = Upstash/Redis. App reads may still work from memory;
   writes fail safe with 503 `persistence_failed`, clients retry.
4. Web `/privacy` fails but API is fine → Cloudflare Pages deploy/DNS;
   Meta review links are at risk, fix before anything else.
5. User-reported error with a `ref xxxxxxxx` → search Render logs for
   that request id prefix (`http.request` / `http.internal_error`).

## What is NOT monitored yet (post-approval / first-client list)

- Worker process health (no HTTP surface; campaign/reminder stalls are
  visible via `/jobs/failed` in-app and billing alerts, not paged).
- Meta webhook delivery failures / template quality drops (in-app
  alerts exist; no external page).
- Log-based alerting (5xx rate, `ready.*_down`, `store.persist_failed`)
  — Render log drains / a log service are a paid-tier decision.
- Synthetic login/send test — needs a dedicated tenant + would send
  real messages; do not automate against client numbers.
