# Akspira WhatsApp — Staging / Production Runbook (Stage 3 prep, NOT deployed)

No deployment, account creation or payment has been done. This is the plan
Karuna approves before any host is created in her name.

## Host choices (pick one, confirm exact price before paying)
| Piece | Suggested | Why |
|---|---|---|
| Web (React) | Cloudflare Pages | Same as Billing/Venue `pages.dev`, free tier, HTTPS |
| API + worker | One Docker host: Azure Container Apps (India region) or Render | Always-on for webhook + BullMQ worker; scale later |
| PostgreSQL | Managed PG (Azure Database for PostgreSQL / Neon) | Backups, PITR; never run prod DB in compose volume |
| Redis | Managed Redis (Upstash / Azure Cache) | BullMQ queues, broadcast pacing |
| Domain | `app.akspira.in` (web) + `api.akspira.in` (API/webhook) | Meta requires public HTTPS webhook |

Rough MVP hosting estimate: Rs.500–1,500/month depending on host — confirm
exact plan price at signup; do not treat this as a quote.

## Env (secrets only in host secret store, never in git)
Required: `JWT_SECRET`, `WEBHOOK_VERIFY_TOKEN`, `META_APP_SECRET`,
`META_APP_ID`, `META_EMBEDDED_SIGNUP_CONFIG_ID`, `TOKEN_ENCRYPTION_KEY`
(>=16 chars), `DATABASE_URL`, `REDIS_URL`, `PUBLIC_BASE_URL=https://api.akspira.in`,
`SEED_DEMO=false`, `DEV_MODE=false`.
Optional: `META_ACCESS_TOKEN` (fallback only; per-project encrypted token is
preferred), `BROADCAST_RATE_PER_MINUTE`, `LOG_LEVEL`, `PORT`.

## Deploy steps (staging first)
1. Create managed Postgres + Redis; note connection strings into secret store.
2. Build/push API image (`Dockerfile.api`), deploy API + worker (same image,
   worker command `node src/worker.ts`) with env above.
3. Migrations run automatically on API start (`createContextAsync` ->
   `runMigrations`, applies 001/002/003 once, tracked in schema_migrations).
   Verify logs: `store.postgres_ready`, then `GET /ready` -> store=postgres.
4. Deploy web to Cloudflare Pages with `VITE_API_BASE=https://api.akspira.in`.
5. Meta app: set webhook callback `https://api.akspira.in/webhook` +
   verify token; subscribe `messages` field. Publish `/privacy` + `/terms`
   (review drafts first, add support email).
6. Smoke test staging: register tenant, embedded-signup a test number,
   send template, reply flow booking, STOP, campaign to own number,
   check reports reconciliation diff = 0, restart API (data survives),
   kill worker mid-campaign (jobs resume).
7. Only then: Meta business verification / display-name / app review /
   Tech Provider path; onboard first client number.

## Rollback
- App: redeploy previous image tag (keep last 3). DB migrations are
  additive (new tables/columns) so old code runs on new schema.
- Data: managed PG point-in-time restore; take a snapshot before each
  migration deploy.
- Webhook: Meta retries failed deliveries; dedupe by meta message id
  prevents double replies after rollback.

## Known limits before prod (honest)
- Postgres sync is row-level last-writer-wins, full-collection upsert per
  mutation (see src/store/pg-sync.ts). Fine for MVP scale; add dirty
  tracking / async repository before high write volume.
- Live Postgres/Redis/Meta unverified in build VM (fake-tested only).
- Meta India per-message rates in config are placeholders — verify.
- CI workflow file (.github/workflows/ci.yml) still needs GitHub App
  workflow permission to push.
