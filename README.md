# Akspira WhatsApp — TypeScript platform (v0.6.0, pilot hardening)

Stack approved by Karuna 2026-12-26: **TypeScript everywhere — Node API + PostgreSQL + Redis/BullMQ + React.**
This supersedes the Angular/.NET skeleton (`akspira-whatsapp-app-dotnet/`, reference only) and the
vanilla Node prototype (`akspira-whatsapp-app/`, interim demo). Packages: Starter ₹2,500 reply only ·
Growth ₹4,999 booking/reminder/review · Premium ₹7,999 repeat sales. Meta message charges separate.

## Framework path taken (honest note)

Stage 1 is a **dependency-light TypeScript Node API** (built-in `http`, Node 22+ native type-stripping,
zero runtime dependencies) with **Nest-like module boundaries** (`src/modules/*.service.ts`, one service
per domain, constructor injection in `src/app.ts`).

Why not NestJS yet: the build VM had ~316 MB RAM available and a tight storage quota (a .NET SDK
install had already failed on quota the same evening). `typescript` + `@types/node` installed cleanly
(26 MB, 8 s) and native type-stripping runs the API and tests with no build step, so Stage 1 proves
logic fast and cheap. NestJS + Express + RxJS would add a large dependency tree and a compile step
for no Stage 1 functional gain.

Migration to NestJS later is mechanical: each `*.service.ts` becomes an `@Injectable()` provider,
`src/app.ts` route table becomes controllers, `createContext()` becomes the root module. Services
already avoid framework imports, so no business logic changes. Do it when the team/hosting needs
Nest conventions, not before first client.

## Status 2026-12-28 — parallel developer team pass
Four parallel teams (backend reliability, frontend UX, QA/security/load, release readiness)
plus coordinator integration: tenant/wallet/webhook/queue hardening, dead-letter visibility,
JWT exp/role + logger redaction fixes, client-ready UX empty/loading/error states and
confirm modals, 39 new tests (**139/139 pass**, typecheck + web build + backup smoke pass),
release docs in `docs/` (env checklist, smoke/rollback, Meta review, pilot onboarding,
QA security/load report). Not deployed; external gates: free staging signups, Meta
verification/display-name/templates, live Postgres/Redis/Meta smoke, payment provider,
verified Meta rates. See docs/qa-security-load-2026-12-28.md.

### v0.6.0 overnight waves 2–4 (2026-12-28)
Wave2: cross-tenant Meta-id claim protection (phone/WABA, Wave4 adds
catalogId — format + uniqueness 409, DB unique indexes migrations 009/010),
env token bound to `META_PLATFORM_PHONE_NUMBER_ID`/`META_PLATFORM_WABA_ID`,
milli-paise rate truth (marketing 86.31p, utility/auth/service 11.5p ex-GST,
+18% GST exposed not debited, 1,000 free service/month — all UNVERIFIED until
Karuna confirms Meta pricing), onboarding completeness, campaign draft truth.
Wave3: general + auth rate limits, `TRUST_PROXY` hop handling, bounded
idempotency, media sniffing/host allowlist, final public legal pages
(privacy/terms/data-deletion, effective 2026-12-28), rich demo seed,
`/health` version identity. Wave4: Starter→Growth auto-enables
booking/reminder/review defaults (+ completeness/settings prompt if off),
Cloudflare Pages `web/public/_headers` (CSP allowing Facebook embedded-signup
domains, frame/HSTS/referrer/permissions), Venue apple-touch-icon + manifest.
**172/172 tests**, typecheck + web build + backup smoke pass; final UI
harness (`screenshots-overnight/final-*`, 12 routes desktop 1440 + mobile 390,
320/1920 spot checks, legal pages) shows no horizontal overflow.
Wave5 (extra depth, local only — not pushed/deployed): team-shared saved
replies API (`GET/POST/PATCH/DELETE /saved-replies`, tenant+project scoped,
creator-or-admin edit/delete, soft delete, migration 011) with inbox UI,
one-time localStorage migration + offline browser fallback; Products
edit/delete (soft delete, SKU re-create) + catalogue readiness checklist
(`GET /projects/:id/catalog/readiness`); Audit facet dropdowns + IST date
range + load-more; Flows dental/boutique/salon presets, plain-language
flow-check validation, simulator quick taps + tappable bot buttons +
contact picker; Settings service-line validation. Agent gating kept
(readiness/saved-replies read for agents; manage/sync/simulate/presets
owner-admin or creator). **177/177 tests**, typecheck + web build pass;
`screenshots-wave5/` desktop 1440 + mobile 390, overflow 0.
Free staging is deployed (Pages + Render + Neon + Upstash, mock Meta sends);
production client onboarding still waits Meta business verification /
app review, verified rates + GST decision, and a real payment provider.

## Run locally

```bash
cd akspira-whatsapp-ts
npm install        # devDeps only: typescript + @types/node (~8 s)
npm test           # node:test suite (see Status above for current count)
npm run typecheck  # tsc --noEmit
npm start          # API on http://localhost:4174, demo seeded
```

Demo login (local only): `demo@akspira.local` / `demo-password`
Try the flow: `POST /auth/login`, then `POST /flows/simulate` with the seeded contact id and
texts `hi` → `Price List` → `Book Appointment` → name → `1` → a future date/time. `STOP` opts out.

Frontend (React + Vite + TS, original Akspira UI):

```bash
cd web && npm install && npm run dev   # http://localhost:5173
```

> Frontend build **verified 2026-12-26** (`npm run build` in web/: tsc + vite pass).
> CI (`.github/workflows/ci.yml`) also builds it on push.

Docker (api + web + postgres + redis):

```bash
cp .env.example .env   # fill real secrets
docker compose up --build
```

Note: API services still run on the in-memory store (single process) even under compose;
Postgres/Redis containers are provisioned and schema auto-applies. Stage 2 adds the
Postgres repository adapter + migration runner and BullMQ queue adapter (optional deps
`pg`/`bullmq`/`ioredis`, dynamically imported only when DATABASE_URL/REDIS_URL set).
Worker: `REDIS_URL=redis://localhost:6379 npm run worker` or
`docker compose --profile worker up`. Migrations: `DATABASE_URL=... npm run migrate`.
Full shared-store swap (API + worker on Postgres) is Stage 3 — until then run one process.

## Deployment constraint — single API + single worker (WA-A1 interim)

Each process holds a full in-memory copy of the store, write-through to
Postgres (row-level last-writer-wins). Until the store becomes a row
repository, deploy **exactly one API instance and one worker**:

- `PROCESS_ROLE=api` (default for `src/main.ts`): with `REDIS_URL` set the
  API is producer-only and does **not** register BullMQ workers.
- `PROCESS_ROLE=worker` (default for `src/worker.ts`): the single queue
  consumer. Jobs serialise in-process; the store reloads before each job,
  never while another job/request is in flight.
- `PROCESS_ROLE=all` is single-process dev/test only and is refused by the
  production boot guard when `REDIS_URL` is set.
- Do not scale the API or worker horizontally. Compose Postgres/Redis are
  not published on host ports; Redis requires `REDIS_PASSWORD` and
  Postgres requires `POSTGRES_PASSWORD` in `.env`.

## What's real (Stage 1 + 2 + 3 + 4, tested)

- JWT auth (HS256, expiry, scrypt password hashing), roles owner/admin/agent, role-gated routes
- Tenant isolation on every access — cross-tenant ids return 404 (tested with direct ids)
- Contacts CRUD + tags + opt-in/opt-out; conversations/messages store
- Generic booking flow engine (Slice 2 settings-driven; dental is only demo seed config):
  hi → menu → price/location → book → name → service → datetime → confirm, reprompts, STOP/START
- Webhook GET verify + POST HMAC signature check, inbound handling, duplicate-delivery dedupe,
  status callbacks
- Mock Meta send enforcing: opt-out block, 24-hour service window (free-form blocked outside,
  template required), approved-template-only, wallet debit before send
- Wallet ledger: per-category debit (researched milli-paise rates in `src/config.ts`, ex-GST, UNVERIFIED — verify Meta pricing before billing),
  insufficient-balance block before send, top-up, balance-after on every entry
- Campaigns: opted-in audience by tag, total-cost wallet check before first send
- Queue abstraction (`JobQueue`) with in-memory adapter; reminder (T-2h) and review (T+2h)
  jobs scheduled on booking, workers send utility templates
- PostgreSQL schema/migration for all entities (`db/migrations/001_init.sql`)
- React skeleton: dashboard/inbox/contacts/flows(simulator)/templates/campaigns/settings
- Dockerfiles, compose (api/web/postgres/redis + opt-in worker profile), GitHub Actions CI
- **Stage 2 Meta Cloud API client** (`src/modules/meta-client.ts`): text + template send via
  Graph API, error classification (rate-limit/window/invalid-number/template/auth/server,
  retryable vs permanent), webhook status apply (no downgrade, failed error capture).
  Live only when token configured (per-project encrypted token via `POST /projects/:id/meta`,
  else `META_ACCESS_TOKEN`); **mock remains default**. Failed dispatch refunds wallet debit.
- **Encrypted token storage**: AES-256-GCM (`src/core/crypto-box.ts`, `TOKEN_ENCRYPTION_KEY`),
  token never returned by API (`metaConnected` boolean only)
- **Template sync**: `POST /templates/sync` (WABA list -> upsert name+language, status mapped),
  `POST /templates/:id/submit` (create on Meta -> pending)
- **PostgreSQL adapter** (`src/store/pg-store.ts`): parameterised tenant-scoped queries, row
  mappers, fake-pool tested; migration runner `npm run migrate` (`db/migrations/002_stage2.sql`:
  refresh_tokens, password_resets, campaign recipient fields, opt_in_source, message errors)
- **BullMQ/Redis queue adapter** (dynamic optional import, clear error if packages missing),
  delayed jobs, attempts + exponential backoff, per-tenant token-bucket broadcast pacing,
  worker entrypoint `src/worker.ts`
- **Auth hardening**: 1h access JWT + rotating refresh tokens (hashed, family reuse detection),
  logout, password reset (hashed/1h/single-use; token exposed only with `DEV_MODE=true` until
  email delivery lands), login rate limit 5 failures/15 min
- **Contacts CSV import/export**: Indian mobile normalisation, dedupe, opt-in source required,
  per-row error report (`POST /contacts/import`, `GET /contacts/export`)
- **Reports** (`GET /reports/summary`): messages by category/day, wallet vs expected-spend
  reconciliation (difference must be 0), bookings, opt-outs — tenant-scoped
- **Broadcast execution**: recipient rows, scheduledAt, pacing delays, pause/resume/cancel,
  per-recipient status/cost/error, opt-out re-checked at send time, webhook delivery sync
- **Stage 3 Postgres store swap** (`src/store/pg-sync.ts`): load-on-start + write-through
  upserts + worker reload; seed works on both stores; fake-pool round-trip tested
- **Embedded signup onboarding** (`src/modules/onboarding.service.ts`): code exchange ->
  WABA/number fetch -> number register (PIN, never stored) -> webhook subscribe ->
  encrypted token per project; `GET /projects/:id/onboarding/status`,
  `POST .../onboarding/complete|register|subscribe`, `GET /onboarding/config`
- **Media + interactive + catalogue**: image/document/audio/video send, reply buttons
  (<=3) / list (>3) in flow engine + `POST /messages/media|interactive|catalogue`,
  inbound media/list-reply webhook handling, media download client (fake-fetch tested)
- **Products CRUD** (`/products`, retailer_id SKU, tenant isolation) + catalogue payload
- **React UI wiring**: templates sync/submit, CSV import, reports, campaign
  send/pause/resume/cancel, products, onboarding status in Settings; build verified
- **Deploy prep**: prod/dev compose profiles, non-root Dockerfile + healthcheck,
  `/health` + `/ready`, graceful shutdown (API + worker), structured JSON logging
  with secret redaction, privacy/terms/data-deletion pages (final, effective 2026-12-28; `web/public/*.html` + API `/privacy` `/terms` `/data-deletion`, markdown mirrors in `docs/`),
  staging runbook (`docs/staging-runbook.md`) — **nothing deployed**
- **Stage 4 embedded signup UI** (`web/src/embedded-signup.ts`): Meta JS SDK
  loaded dynamically, FB.login with config_id, WA_EMBEDDED_SIGNUP sessionInfo
  parsing, code+session exchange to backend, status polling with backoff,
  PIN input (never stored), error/cancel states. Pure helpers unit-tested;
  no app/config id in code (from `GET /onboarding/config`)
- **Stage 4 Meta Catalog sync** (`src/modules/catalog-sync.service.ts`):
  batch push (UPDATE/DELETE, chunked, handles), pull/reconcile
  (missing_on_meta / extraOnMeta), per-product sync state + report endpoint
  `GET /projects/:id/catalog/sync-report`, UI sync/pull buttons. Mock
  projects fail clearly — no fake "synced"
- **Stage 4 media upload/download** (`src/modules/media.service.ts`):
  WhatsApp multipart media upload -> media id, resumable Graph upload
  sessions/chunks -> file handle, inbound download into storage abstraction
  (in-memory default) with WhatsApp type/size limits + dedupe
- **Stage 4 audit + email**: `GET /audit` (actor/action/date filters,
  owner/admin) + Audit UI page; password-reset email provider abstraction
  (console/none; real SES/SMTP after sender approval, no real sending yet);
  legal pages finalised in Wave3 (no draft marking; WhatsApp contact +91 91235 40915)
- **Stage 4 hardening**: security headers, CORS allowlist (`CORS_ORIGINS`),
  body-size limit 413 (`MAX_BODY_BYTES`), webhook replay window
  (`WEBHOOK_MAX_EVENT_AGE_SECONDS`, default 7d), Idempotency-Key replay on
  message send/template/media + campaign create (409 on body mismatch),
  backup/restore runbook (`docs/backup-restore.md`), local load-test script
  + results (`docs/load-test-results.md`: 500 req, 635 req/s, p95 91ms mock)
- **Slice 1 pilot safety + operator console**: real login/register/forgot/reset
  UI with rotating refresh (auto-refresh on 401, logout revokes); project
  switcher + create; inbox thread view with unread counts, assign-to-teammate,
  close/reopen, human reply (auto-pauses bot), bot pause/resume handoff
  (STOP/START still honoured while paused); `/flows/simulate` 404s in
  production and is owner/admin only; `/jobs` tenant-scoped + sanitized;
  template status server-controlled (client cannot self-approve; starts
  pending, Meta submit/sync decides); agents cannot export contacts,
  re-opt-in, or create templates; webhook requires exact `phone_number_id`
  match (unknown numbers ignored, no sole-project fallback); contacts CSV
  export is authenticated download (no localhost link). Migration
  `db/migrations/005_slice1_inbox.sql`.

- **Slice 2 configurable business flow + booking/template pack**:
  per-project settings (`GET/PATCH /projects/:id/settings`, Settings UI form) —
  business name, greeting, services/prices, location, per-day hours, timezone
  (default `Asia/Kolkata`), booking/reminder/review toggles, slot duration +
  capacity, human-help keyword, language (`en`/`ta`/`tanglish` string packs),
  review link. Generic defaults on project creation — no vertical copy leakage
  (two-tenant tested). **Plan gate**: Starter (reply-only) can never enable
  booking/reminders/review — enforced in settings write, flow menu/intent and
  booking API (`403 plan_gate`); Growth/Premium can. Bookings API + UI page:
  list/filter, create, cancel, reschedule, complete; double-booking rejected
  beyond slot capacity (`409`), outside-hours/closed-day rejected (`422`),
  flow reprompts for another slot; human keyword pauses bot + flags thread
  `needs-human` for the operator inbox. Default template pack provisioned
  **pending** per project (`appointment_confirmation`, `appointment_reminder`,
  `review_request`, `festive_offer`, with positional param labels;
  `POST /projects/:id/template-pack/provision` idempotent) — Meta approval
  still required before send. Parameter mapping: confirmation/reminder/review
  params built from booking + settings; reminder (T-2h)/review (T+2h) jobs
  carry booking id + appointment time and self-neutralise when cancelled or
  rescheduled. Template-status webhook (`message_template_status_update`,
  matched by WABA + name/language) syncs approved/rejected + reason + Meta id.
  Campaigns: params with `{{name}}`/`{{business}}` tokens resolved per
  recipient and stored on recipient rows; `GET /campaigns/:id/preview`
  (recipients, opt-out exclusions, unit/total cost, wallet sufficiency,
  rendered sample — no send/debit); `POST /campaigns/:id/test-send`
  test-to-own-number, mock-flagged when Meta not connected. Migration
  `db/migrations/006_slice2_business_flow.sql`; settings persist via pg-sync.
- **Slice 3 billing + durable operations** (`src/modules/billing.service.ts`,
  `docs/billing-operations.md`): server-controlled plan (register = Starter
  trial, self-upgrade impossible), subscription/trial/suspended state,
  manual UPI/bank invoice+reference orders approved only by platform admin
  (`PLATFORM_ADMIN_EMAILS`), provider webhook abstraction (HMAC, idempotent,
  duplicate-safe), wallet top-up orders credited only after approval (no
  direct mint), plan quotas (contacts/templates/users/projects/campaigns/
  messages), low-balance alerts API + Billing UI, suspended cannot
  send/campaign, env-configurable Meta rates with UNVERIFIED warning until
  `META_RATES_VERIFIED=true`. Persistence: persist-before-response with
  503 on failure, dirty-tracking upserts, transactional batch + advisory
  single-writer lock, real `/ready` DB/Redis checks, backup/restore smoke
  (`npm run backup:smoke`), S3 + HTTP/SES email adapters behind interfaces
  (mock-safe). Migration `db/migrations/007_slice3_billing.sql`.
- **Pilot hardening** (migration `db/migrations/008_pilot_hardening.sql`):
  teammate invites (`POST/GET /users/invites`, revoke, public
  `POST /auth/invites/accept`; hashed single-use 7-day token shown once to
  the creating admin + emailed when a provider is configured; plan quota
  counts users + pending invites; Settings → Team UI + Accept-invite login
  tab); inbox near-realtime polling (5s list+thread, pauses when tab
  hidden, draft-safe) with 24h-window status; approved-template send from
  inbox (`POST /conversations/:id/template`) for outside-window replies;
  campaigns read-only for agents (create/preview/recipients/send admin-only,
  API + UI); IST (Asia/Kolkata) report day buckets + admin CSV export
  (`GET /reports/export.csv`); failed-message retry centre
  (`GET /messages/failed`, `POST /messages/:id/retry` as a new message with
  original kept, campaign recipient retry); quality/messaging-limit/
  failed-message/template-rejected alerts wired into dashboard + billing
  (same `alerts()` source), fed by `phone_number_quality_update` /
  `account_update` webhooks. Original Akspira theme + in-app modals kept.

## Env vars (v0.6.0)

Full table with required/secret/failure mode: `docs/env-checklist.md`;
placeholders for all of them: `.env.example`. Highlights:
`META_ACCESS_TOKEN` (unset = mock; if set, bound to
`META_PLATFORM_PHONE_NUMBER_ID`, optional `META_PLATFORM_WABA_ID` must also
match), `META_GRAPH_VERSION` (default v21.0), `META_API_BASE_URL`,
`TOKEN_ENCRYPTION_KEY` (>=16 chars, required to store project tokens),
`DEV_MODE` (never true in prod), `BROADCAST_RATE_PER_MINUTE` (default 60),
`DATABASE_URL`, `REDIS_URL` (unset = in-memory store/queue), `TRUST_PROXY`
(trusted proxy hops: 1 = Render, 2 = Cloudflare+Render),
`RATE_LIMIT_PER_MINUTE` (3000) + `AUTH_RATE_LIMIT_PER_MINUTE` (120),
`MEDIA_MAX_BODY_BYTES`, `IDEMPOTENCY_TTL_HOURS`/`IDEMPOTENCY_MAX_RECORDS`,
rates `META_RATE_<CAT>_MILLI_PAISE` (marketing 86310, others 11500, ex-GST,
UNVERIFIED) + `META_GST_RATE_PERCENT` (18, exposed not debited) +
`META_FREE_SERVICE_PER_MONTH` (1000) + `META_RATES_VERIFIED` (false until
owner-verified). Web build only: `VITE_API_BASE` (Pages, public).

## Remaining gaps (not done, not faked)

1. Live Postgres/Redis/Meta unverified in build VM (no services/credentials there);
   adapters fake-tested only. First staging deploy must smoke-test all three
   (runbook checklist in `docs/staging-runbook.md`).
2. Postgres sync is row-level last-writer-wins (dirty-tracked, transactional,
   advisory-locked since Slice 3); deletions not propagated. True async
   repository before high write volume / multi-writer API replicas.
3. Embedded signup UI built but not live-tested against Meta (needs app id +
   config id + business verification/KYC + Tech Provider approval).
4. Catalog sync + media upload/download fake-tested only; live Meta smoke
   after KYC. S3 + HTTP/SES email adapters built (Slice 3) but need real
   bucket/provider credentials + sender domain to go live; WhatsApp Flows
   not built.
5. Production gates: owned domain/HTTPS, Meta business verification /
   display-name / app review (legal pages are final; support contact is the
   WhatsApp Business number), CI workflow file still needs GitHub App
   workflow permission to push. Free staging is live but pre-v0.6.0 until
   the coordinator deploys this build (verify `_headers` + apple-touch-icon
   content-type after deploy, not just status).
6. Verify Meta per-message rates for India, set `META_RATE_*_MILLI_PAISE` +
   `META_RATES_VERIFIED=true` and decide GST recovery before billing clients.
7. No real payment provider chosen yet: manual approval + generic webhook
   abstraction only. Provider payload mapping + GST invoicing pending owner
   decision. Restore drill against live Postgres pending staging host.

## Security notes

- Secrets only via env (`.env.example` has placeholders). Demo credentials are local-only.
- Tenant scope always comes from the JWT, never from request body.
- Webhook signature verified with HMAC + timing-safe compare before parsing events.

## Release readiness (pilot pack, 2026-12-28 — docs only, NOT deployed)

- Free staging exact steps (Cloudflare Pages + Render + Neon + Upstash):
  `docs/free-staging-no-domain.md` (incl. upgrade triggers)
- Every env var code reads (44 API/worker + 1 web + 3 compose = 48),
  required/optional, secret vs public, failure modes: `docs/env-checklist.md`
- Ordered smoke checklist + rollback per service:
  `docs/smoke-test-and-rollback.md`
- Meta app review/KYC checklist (AiSensy agency first, own platform later):
  `docs/meta-app-review-checklist.md`
- Pilot client onboarding runbook (₹2,500/₹4,999/₹7,999 + Meta actuals):
  `docs/pilot-client-onboarding.md`
- Paid/VPS path: `docs/stage5-staging-package.md`; backup:
  `docs/backup-restore.md`; billing: `docs/billing-operations.md`
