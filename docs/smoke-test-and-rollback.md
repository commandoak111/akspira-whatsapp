# Smoke test + rollback — pilot release (prepared, NOT deployed)

Run in order after every deploy. Stop at first failure; do not onboard a
client on a half-green stack. Own numbers/accounts only — never a client's
number for smoke. Free-staging URLs below; swap in owned domain later.
Related: `free-staging-no-domain.md` (deploy), `env-checklist.md`,
`backup-restore.md`, `billing-operations.md`.

Set once per session (no secrets in shell history beyond your own token):

```bash
API=https://<service>.onrender.com
WEB=https://<project>.pages.dev
```

## A. Health (wake first — Render Free sleeps after 15 idle min, ~1 min wake)

| # | Check | Expected |
|---|---|---|
| A1 | `curl -s $API/health` | `200 {"ok":true,"service":"akspira-whatsapp-ts",…}` |
| A2 | `curl -s $API/ready` | `200`, Postgres + Redis/BullMQ checks OK (503 + per-check detail = DB/Redis env or provider down) |
| A3 | `curl -I $WEB` | `200`, Pages serves UI |
| A4 | Open `$WEB`, hard-refresh | Login screen loads, no CORS error in browser console (CORS error = `CORS_ORIGINS` ≠ exact Pages origin → fix on Render, redeploy) |
| A5 | `curl -s $API/privacy` and `$API/terms` | `200` HTML with support contact (needed for Meta review) |

## B. Auth + tenant

| # | Check | Expected |
|---|---|---|
| B1 | Register a fresh tenant on UI (or `POST $API/auth/register`) | `201`; lands on Starter trial (14d), **no demo seed data visible** (seed data = `SEED_DEMO` not `false` — stop, fix, wipe) |
| B2 | Logout, login again (`POST $API/auth/login`) | `200` + JWT; wrong password rejected |
| B3 | Create project (`POST $API/projects`, owner role) | `201`; project listed on reload (proves Postgres persistence, not memory) |
| B4 | Restart/redeploy Render service, login again | Tenant + project still there (Neon persistence proven) |

## C. Mock send (before Meta live — safe default)

With no per-project Meta token, sends are mock: nothing reaches WhatsApp.

| # | Check | Expected |
|---|---|---|
| C1 | Add own number as opted-in contact | Contact saved with opt-in source |
| C2 | `POST $API/messages/send` (or UI) to own contact | Success response, message in inbox thread, wallet/ledger entry per rate config, **no real WhatsApp message** while mock |
| C3 | Send to a STOP/opted-out contact | Blocked, not queued |

## D. Webhook verify (Meta dashboard + manual)

| # | Check | Expected |
|---|---|---|
| D1 | `curl "$API/webhook?hub.mode=subscribe&hub.verify_token=<WEBHOOK_VERIFY_TOKEN>&hub.challenge=ping123"` | `200` body exactly `ping123` |
| D2 | Same with wrong token | Rejected (non-200 / no challenge echo) |
| D3 | Meta dashboard → WhatsApp → Configuration: callback `$API/webhook`, same verify token, subscribe `messages` | Meta shows verified/subscribed |
| D4 | (After Meta live) Send "hi" from own WhatsApp to the business number | Reply arrives, inbox thread + contact created; send STOP → bot silent; START → re-opt-in. First message after sleep may take ~1 min — note actual delay |

## E. Campaign dry run (own number only)

| # | Check | Expected |
|---|---|---|
| E1 | Create template (draft), preview campaign `GET $API/campaigns/:id/preview` | Audience = only opted-in, cost estimate shown, sample recipients correct |
| E2 | Send campaign to audience of exactly your own number | Delivered/mock-sent once; status counts reconcile; reports diff = 0 |
| E3 | Pause/resume/cancel controls | State changes honoured; no duplicate sends after resume (idempotency/dedupe) |
| E4 | Booking flow: book appointment via bot/UI | Confirmation + reminder + review jobs created; jobs fire while service awake (note delay if it slept) |

## F. Billing guardrails

| # | Check | Expected |
|---|---|---|
| F1 | `GET $API/billing` as tenant | Starter trial, days left, `META_RATES_VERIFIED=false` warning visible until rates verified |
| F2 | Wallet top-up order | Creates **pending** order only — balance unchanged until platform-admin approval |
| F3 | Approve as `PLATFORM_ADMIN_EMAILS` owner; try approve as tenant | Owner approval credits exactly once; tenant self-approve rejected |

## G. Backup check

| # | Check | Expected |
|---|---|---|
| G1 | Local: `npm run backup:smoke` | Snapshot checksum + round-trip verify passes |
| G2 | Neon console: branch/restore point exists; manual `pg_dump "$DATABASE_URL" -Fc -f akspira-$(date +%F).dump` from a trusted machine | Dump file created, stored encrypted off-host (see `backup-restore.md`) |
| G3 | Restore drill into a throwaway Neon branch/DB, point a scratch API at it, `/ready` + login | Data readable; record date+duration in `backup-restore.md`. **Required once before first paying client** |

## H. Usage snapshot (free-tier watch)

Record after smoke: Render instance hours, Neon CU-hours/storage,
Upstash commands used. BullMQ polling burns Upstash commands even idle —
check daily in week one (500K/month cap). See upgrade triggers in
`free-staging-no-domain.md`.

---

# Rollback procedure per service

General rule: migrations are additive, so old code runs on new schema.
Roll back code first; restore data only if data itself is corrupted
(accepts losing writes since the dump). Take a `pg_dump` before every
deploy that includes a migration.

| Service | Rollback steps | Watch out |
|---|---|---|
| **Render API/worker** | Dashboard → service → Deploys → previous successful deploy → **Rollback** (or redeploy previous git commit). Then re-run smoke A+B. | Env var changes are **not** rolled back with code — revert env separately in dashboard. Changing `JWT_SECRET` logs everyone out; never "roll back" `TOKEN_ENCRYPTION_KEY` to a different value (stored Meta tokens break). |
| **Cloudflare Pages web** | Pages project → Deployments → previous deployment → **Rollback**. | `VITE_API_BASE` is baked at build time — old deployment carries its old API URL; confirm it still points at the live API. |
| **Neon Postgres** | Prefer: create branch from pre-deploy restore point, verify, then point `DATABASE_URL` at it and redeploy Render. Or `pg_restore` the pre-deploy dump (see `backup-restore.md`). | Point-in-time/branch restore loses writes after that point — announce to pilot client first. Free tier: check restore window in console before relying on it. |
| **Upstash Redis** | No data rollback — queue only. If jobs are poisoned: pause campaigns in UI, flush only with Karuna's explicit OK, re-derive jobs from Postgres (campaign recipients/bookings live there). | Flushing drops pending reminders/reviews; list affected bookings first. |
| **Meta webhook** | If new API is broken: Meta dashboard → set callback back to previous working URL, or pause by removing `messages` subscription. Meta retries failed deliveries; dedupe by message id prevents double replies after recovery. | Don't change verify token during rollback unless Render env changes in lockstep. |
| **VPS/compose path** (later) | `git checkout <prev-commit> && docker compose -f docker-compose.staging.yml up -d --build`; restore pgdata volume snapshot only if needed (`stage5-staging-package.md`). | Snapshot volume before each deploy. |
| **Env/secret mistake** | Fix value in Render dashboard → redeploy → smoke A–D. If a secret leaked (chat/git/screenshot): rotate it everywhere it is used (`JWT_SECRET` rotation = all sessions invalid; `WEBHOOK_VERIFY_TOKEN` = update Meta dashboard too; `META_APP_SECRET` = reset in Meta dashboard). | `TOKEN_ENCRYPTION_KEY` cannot simply rotate — clients must re-run embedded signup. Treat it as crown jewel. |

## Go / no-go for pilot client

Go only if: A–G green, restore drill (G3) done once, Meta verification +
display name approved for that client's number (see
`meta-app-review-checklist.md`), rates verified or Meta charges explicitly
billed at actuals, and client told plainly about free-tier sleep delay if
still on free stack. Otherwise it is a demo, not a pilot.
