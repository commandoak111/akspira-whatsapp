# Akspira WhatsApp — TypeScript platform (Stage 1 foundation)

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
npm test           # node:test suite (13 tests)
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

Note: Stage 1 API uses the in-memory store even under compose; Postgres/Redis containers are
provisioned and the schema auto-applies, ready for Stage 2 wiring.

## What's real in Stage 1 (tested)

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
- Dockerfiles, compose, GitHub Actions CI (typecheck + test + web build)

## Stage 2 gaps (not done, not faked)

1. PostgreSQL adapter (`pg`) implementing the store surface; Redis/BullMQ queue adapter + worker process
2. Real Meta Cloud API send (replace mock dispatch), embedded signup / WABA onboarding,
   encrypted token storage, template sync/create with Meta, catalogue connect
3. Broadcast rate limiting + per-recipient status (campaign_recipients table ready)
4. Refresh tokens, password reset, CSV contact import, reports, audit-log UI
5. Deploy: staging (Cloudflare Pages web + container API + managed Postgres), domain + HTTPS
   webhook, privacy policy, Meta app review / Tech Provider path
6. Verify Meta per-message rates for India and update `messageRatesPaise`

## Security notes

- Secrets only via env (`.env.example` has placeholders). Demo credentials are local-only.
- Tenant scope always comes from the JWT, never from request body.
- Webhook signature verified with HMAC + timing-safe compare before parsing events.
