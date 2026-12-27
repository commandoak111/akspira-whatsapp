# Akspira WhatsApp — TypeScript platform (Stage 4)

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

## Run locally

```bash
cd akspira-whatsapp-ts
npm install        # devDeps only: typescript + @types/node (~8 s)
npm test           # node:test suite (56 tests)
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

## What's real (Stage 1 + 2 + 3 + 4, tested)

- JWT auth (HS256, expiry, scrypt password hashing), roles owner/admin/agent, role-gated routes
- Tenant isolation on every access — cross-tenant ids return 404 (tested with direct ids)
- Contacts CRUD + tags + opt-in/opt-out; conversations/messages store
- Dental booking flow engine with per-contact state: hi → menu → price/location →
  book → name → treatment → datetime → confirm, invalid-input reprompts, STOP/START
- Webhook GET verify + POST HMAC signature check, inbound handling, duplicate-delivery dedupe,
  status callbacks
- Mock Meta send enforcing: opt-out block, 24-hour service window (free-form blocked outside,
  template required), approved-template-only, wallet debit before send
- Wallet ledger: per-category debit (placeholder rates in `src/config.ts` — verify Meta pricing),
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
  with secret redaction, privacy/terms drafts (`docs/`, served at `/privacy` `/terms`),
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
  legal pages marked DRAFT FOR OWNER REVIEW with support-email placeholder
- **Stage 4 hardening**: security headers, CORS allowlist (`CORS_ORIGINS`),
  body-size limit 413 (`MAX_BODY_BYTES`), webhook replay window
  (`WEBHOOK_MAX_EVENT_AGE_SECONDS`, default 7d), Idempotency-Key replay on
  message send/template/media + campaign create (409 on body mismatch),
  backup/restore runbook (`docs/backup-restore.md`), local load-test script
  + results (`docs/load-test-results.md`: 500 req, 635 req/s, p95 91ms mock)

## Env vars (Stage 2 + 3 + 4 additions)

`META_ACCESS_TOKEN` (unset = mock), `META_GRAPH_VERSION` (default v21.0),
`META_API_BASE_URL`, `TOKEN_ENCRYPTION_KEY` (>=16 chars, required to store project tokens),
`DEV_MODE` (never true in prod), `BROADCAST_RATE_PER_MINUTE` (default 60),
`DATABASE_URL`, `REDIS_URL` (unset = in-memory queue).

## Remaining gaps (not done, not faked)

1. Live Postgres/Redis/Meta unverified in build VM (no services/credentials there);
   adapters fake-tested only. First staging deploy must smoke-test all three
   (runbook checklist in `docs/staging-runbook.md`).
2. Postgres sync is row-level last-writer-wins with full-collection upsert per
   mutation; no cross-process locking, deletions not propagated. Fine at MVP
   scale; dirty-tracking / true async repository before high write volume.
3. Embedded signup UI built but not live-tested against Meta (needs app id +
   config id + business verification/KYC + Tech Provider approval).
4. Catalog sync + media upload/download fake-tested only; live Meta smoke
   after KYC. Media storage is in-memory — move to S3-compatible storage
   before client media matters. Password-reset email needs a real provider
   (SES/SMTP) + sender domain; WhatsApp Flows not built.
5. Deploy itself: host account, domain/HTTPS, Meta business verification /
   display-name / app review, privacy/terms owner review + support email,
   CI workflow file still needs GitHub App workflow permission to push.
6. Verify Meta per-message rates for India and update `messageRatesPaise`.

## Security notes

- Secrets only via env (`.env.example` has placeholders). Demo credentials are local-only.
- Tenant scope always comes from the JWT, never from request body.
- Webhook signature verified with HMAC + timing-safe compare before parsing events.
