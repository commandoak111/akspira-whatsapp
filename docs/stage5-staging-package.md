# Akspira WhatsApp — Stage 5 Staging Deploy Package (prepared, NOT deployed)

Prepared 2026-12-27. Nothing deployed, no account created, no payment made,
no real Meta call. This is the exact package Karuna approves/pays for, then
deploy is a copy-paste run.

Update 2026-12-28: Karuna approved final-product work but no domain
investment now. Use `docs/free-staging-no-domain.md` first: Cloudflare Pages
Free + Render Free Singapore API/in-process worker + Neon Free Postgres +
Upstash Free Redis, with `pages.dev`/`onrender.com` HTTPS URLs. The VPS +
owned-domain package below remains the paid/production migration path.

## Fastest path (recommended for staging)

**One small Docker host (VPS) + `docker-compose.staging.yml`** — API, worker,
Postgres, Redis, web and Caddy (automatic HTTPS) on one box, one bill, one
command. Staging data is disposable, so compose-volume Postgres is acceptable
here; move to managed Postgres/Redis before the first paying client.

### Host options (from docs/staging-runbook.md; confirm exact price at signup)
| Option | Pieces | Cost basis in existing docs |
|---|---|---|
| A. Single VPS + staging compose (fastest) | Everything on one host | Inside the runbook's rough MVP estimate of **Rs.500–1,500/month** total — confirm plan price at signup, not a quote |
| B. Managed split (production shape) | Web: Cloudflare Pages (free tier, same as Billing/Venue); API+worker: Azure Container Apps (India region) or Render; Postgres: Azure Database for PostgreSQL / Neon; Redis: Upstash / Azure Cache | Same Rs.500–1,500/month rough estimate range in runbook; more accounts, slower to set up |
| Domain | `akspira.in` with `app.` + `api.` subdomains (Meta needs public HTTPS webhook; pages.dev is not enough) | Price not recorded in docs — confirm at registrar before paying |

Recommendation: **free no-domain staging first** per
`docs/free-staging-no-domain.md`; **A/B plus owned domain before charging
clients** or promising production reliability.

## What Karuna must approve / pay (nothing else)
1. Domain purchase (`akspira.in` or chosen name) — registrar account in her name.
2. One host account (VPS for option A) — monthly plan inside Rs.500–1,500 estimate.
3. Meta app values from her developer account: `META_APP_ID`,
   `META_EMBEDDED_SIGNUP_CONFIG_ID`, `META_APP_SECRET` (entered by her into
   the host `.env`, never in chat/git).
4. Later, before clients: real email provider (password reset) and managed
   Postgres/Redis if moving to option B.

## Env checklist (host-only `.env`, never committed)
Generate each secret on the host: `openssl rand -hex 32`

Required: `NODE_ENV=production`, `API_DOMAIN`, `APP_DOMAIN`,
`POSTGRES_PASSWORD`, `JWT_SECRET` (>=32 chars), `WEBHOOK_VERIFY_TOKEN`
(>=16), `META_APP_SECRET`, `META_APP_ID`, `META_EMBEDDED_SIGNUP_CONFIG_ID`,
`TOKEN_ENCRYPTION_KEY` (>=16), `SEED_DEMO=false`, `DEV_MODE=false`.
Derived by compose: `DATABASE_URL`, `REDIS_URL`, `PUBLIC_BASE_URL`,
`CORS_ORIGINS`, web `VITE_API_BASE`.
Optional: `META_ACCESS_TOKEN` (fallback only), `META_GRAPH_VERSION`,
`EMAIL_PROVIDER`/`EMAIL_FROM`, `LOG_LEVEL`, `BROADCAST_RATE_PER_MINUTE`.

Boot guard: with `NODE_ENV=production` the API and worker refuse to start if
any secret is missing/placeholder/dev-default, demo seed or dev mode is on,
webhook URL is not https, or CORS is open (`src/config.ts`,
`productionConfigProblems`, unit-tested).

## Exact deploy commands (option A, on the host)
```bash
# 0. DNS first: A records api.<domain> and app.<domain> -> host IP.
#    Wait until both resolve, or Caddy HTTPS issuance will retry/fail.
git clone <repo> akspira-whatsapp && cd akspira-whatsapp
cp .env.example .env   # fill real values; chmod 600 .env
docker compose -f docker-compose.staging.yml up -d --build
docker compose -f docker-compose.staging.yml ps
docker compose -f docker-compose.staging.yml logs -f api worker
curl -s https://api.<domain>/health
curl -s https://api.<domain>/ready   # expect store=postgres
```
Migrations 001–004 apply automatically on API start (tracked in
`schema_migrations`). Postgres/Redis publish no host ports.

## Meta wiring (after staging is up, Karuna's accounts)
1. Meta app webhook callback: `https://api.<domain>/webhook`, verify token =
   `WEBHOOK_VERIFY_TOKEN`; subscribe the `messages` field.
2. Privacy/terms URLs for app review: `https://api.<domain>/privacy`,
   `https://api.<domain>/terms` (review drafts, add support email first).
3. Embedded signup config id into `.env`, restart api+worker.

## Smoke test (staging, own numbers only)
Register tenant -> embedded-signup test number -> send template -> reply
"hi" -> booking flow completes -> STOP honoured -> campaign to own number ->
reports reconciliation diff = 0 -> restart API (data survives) -> kill worker
mid-campaign (jobs resume) -> `/ready` still postgres.

## Rollback
`docker compose -f docker-compose.staging.yml up -d --build` on previous
git commit; migrations are additive so old code runs on new schema. Snapshot
the pgdata volume before each deploy: `docker run --rm -v <project>_pgdata:/d
-v $PWD:/b alpine tar czf /b/pgdata-backup.tgz /d`.

## Blockers / honest limits
- Meta Business verification for Akspira submitted 2026-12-27, in review
  (~2 working days); display-name/higher limits and live Meta smoke wait on it.
  AiSensy KYC is a separate track, also pending.
- No domain/host purchased yet — deploy cannot start until Karuna approves/pays.
- Live Postgres/Redis/Meta never exercised (fake-tested only); first staging
  run is the real test. Docker itself is unavailable in the build VM, so the
  compose file is YAML-validated only, not `docker compose up`-verified.
- Postgres sync is row-level last-writer-wins full-collection upsert — MVP
  scale only (see staging-runbook.md).
- Meta India per-message rates in config are placeholders — verify before
  billing clients. Email provider is console-only until wired.
- CI workflow file still cannot be pushed (GitHub App workflow permission).
