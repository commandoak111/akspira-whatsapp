# Akspira WhatsApp — TypeScript platform (Stage 2)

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
npm test           # node:test suite (32 tests)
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

> Frontend build is **unverified in the build VM** (React/Vite deps not installed there to save
> memory/quota). Source + config are complete; CI (`.github/workflows/ci.yml`) builds it on push.
> Until then the vanilla prototype UI remains the interim demo.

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

## What's real (Stage 1 + 2, tested)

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

## Env vars (Stage 2 additions)

`META_ACCESS_TOKEN` (unset = mock), `META_GRAPH_VERSION` (default v21.0),
`META_API_BASE_URL`, `TOKEN_ENCRYPTION_KEY` (>=16 chars, required to store project tokens),
`DEV_MODE` (never true in prod), `BROADCAST_RATE_PER_MINUTE` (default 60),
`DATABASE_URL`, `REDIS_URL` (unset = in-memory queue).

## Remaining gaps (not done, not faked)

1. Live Postgres/Redis/Meta unverified in build VM (no services/credentials there);
   adapters fake-tested only. First staging deploy must smoke-test all three.
2. Services still on in-memory store; async Postgres repository swap = Stage 3
   (required before API + worker run as separate processes in production).
3. Embedded signup / WABA onboarding, catalogue connect, media messages, Flows (WhatsApp Flows).
4. Password-reset delivery (email/WhatsApp), audit-log UI, React UI for new endpoints.
5. Deploy: staging (Cloudflare Pages web + container API + managed Postgres/Redis), domain +
   HTTPS webhook, privacy policy, Meta app review / Tech Provider path, CI workflow file
   still needs GitHub App workflow permission to push.
6. Verify Meta per-message rates for India and update `messageRatesPaise`.

## Security notes

- Secrets only via env (`.env.example` has placeholders). Demo credentials are local-only.
- Tenant scope always comes from the JWT, never from request body.
- Webhook signature verified with HMAC + timing-safe compare before parsing events.
