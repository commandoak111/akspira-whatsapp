# Overnight QA / security audit — Akspira WhatsApp (Wave 1, 2026-12-28)

Scope: `workspace/akspira-whatsapp-ts` (v0.5.0), staging web
https://akspira-whatsapp.pages.dev, API https://akspira-whatsapp-api.onrender.com.
Guardrails honoured: no live WhatsApp sends, no number registration, no secrets
read/printed, no destructive staging data. Staging checks were read-only
GET/HEAD + CORS probes. Suspected bugs were reproduced against a local
in-process instance (mock Meta, in-memory store) only. No code edited; this
report is the only file written. Note: `docs/qa-security-load-2026-12-28.md`
(Team C, earlier tonight) already exists — its 8 `BUG:` tests now **pass**
(fixed since), so this audit re-ran everything fresh and looked for what
remains / what is new.

## Results summary

| Check | Result |
|---|---|
| Full test suite `npm test` | **139 pass / 0 fail / 0 skipped**, 26.5 s (Node v24.22.1) |
| Typecheck `npm run typecheck` | **Pass** (exit 0) |
| Web build `cd web && npm run build` (`tsc --noEmit && vite build`) | **Pass**, 1.73 s, 33 modules |
| Web bundle | JS `index-*.js` 220.86 kB (gzip 67.26 kB), CSS 21.34 kB (gzip 5.31 kB), `index.html` 0.79 kB (gzip 0.44 kB). Single JS chunk, no code-splitting. |
| Backup smoke `npm run backup:smoke` | **Pass** — in-memory snapshot→JSON→restore→verify round-trip, counts as seeded (1 tenant/user/project/contact, 4 templates, 1 flow, 2 products). Not a Postgres drill (`--pg` only prints manual commands). |
| Load test (local mock, `env -i` so no inherited staging env) | 500 req @ conc 20: 0 errors, 245 req/s, p50 41 ms / p95 203 / p99 789 / max 882. 2,000 req @ conc 50: 0 errors, 633 req/s, p50 70 / p95 124 / p99 551 / max 604. In-process, in-memory store/queue, mock sends, loopback — says nothing about Postgres/Redis/Meta/TLS or multi-tenant volume. Host contention swings results ~2× run to run. |

## Staging checks (read-only, 2026-12-27 ~22:21 UTC)

| URL | Status | Notes |
|---|---|---|
| API `GET /health` | 200, 0.85 s | `{"ok":true,"service":"akspira-whatsapp-ts","stage":4}` |
| API `GET /ready` | 200, 1.30 s | `store:postgres, queue:redis/bullmq, checks ok` — Neon + Upstash reachable |
| Web `GET /` | 200, 0.58 s | 788 B shell; JS `index-7KpQ3Cb9.js` 221,078 B (hash differs from local build because `VITE_API_BASE` is baked in; size matches, API base correctly points at Render) |
| Web `GET /privacy` `/terms` `/data-deletion` | 200 / 200 / 200 | Full static pages (8.7 / 8.4 / 6.5 kB) |
| API `GET /privacy` `/terms` | 200 / 200 | **Old short DRAFT versions** ("DRAFT FOR OWNER REVIEW", support-email placeholder) — see BUG-9 |
| API `GET /data-deletion` | **401** | No public route on API (falls through to JWT gate) — see BUG-9 |
| API CORS, `Origin: https://evil.example` | no `Access-Control-Allow-Origin` | Allowlist enforced on staging ✓ |
| API CORS, `Origin: https://akspira-whatsapp.pages.dev` | echoed exactly | ✓ |
| API security headers | CSP `default-src 'none'`, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store` | ✓ (no HSTS from app; Cloudflare/Render may add at edge — not observed) |
| Web security headers | only `nosniff` + `Referrer-Policy: strict-origin-when-cross-origin` (Cloudflare defaults) | **No CSP, no X-Frame-Options, no HSTS** — no `web/public/_headers` exists. See BUG-6 |

Not verified on staging (would need credentials/env access, out of scope):
`NODE_ENV=production` actually set on Render (the whole production guard,
demo-seed ban, flow-simulate ban and CORS requirement key off it — BUG-10),
whether `META_ACCESS_TOKEN` is set (BUG-2), whether demo tenant/seed exists
in the staging DB, worker process running separately.

## What held up

- **Tenant isolation / authz**: cross-tenant read/write attempts across
  contacts, projects, settings, Meta connect, media, onboarding, catalog,
  wallet, templates, campaigns, products, billing, bookings, conversations
  all 400/403/404 with no data leak (Team C + Team A suites, still green).
  Tenant scope always from JWT, never body; registration `plan` ignored.
- **Agent role escalation**: 26 owner/admin actions all 403 for agents.
- **JWT**: HS256 HMAC, `timingSafeEqual`, tampered/`alg=none`/wrong-secret/
  expired/no-`exp`/string-`exp`/bogus-role all 401. 1 h access TTL.
- **Refresh tokens**: hashed at rest, rotation, reuse revokes whole family.
  Password reset hashed, 1 h, single-use, revokes sessions, enumeration-safe
  response. Passwords scrypt + per-user salt. Meta tokens AES-256-GCM,
  never echoed (`publicProject` strips them).
- **Webhooks**: Meta HMAC-SHA256 constant-time, sha1-downgrade/tamper/stale
  (>7 d)/future-dated rejected, message-id dedupe, unknown
  `phone_number_id` never lands in another inbox, flow-failure un-marks
  dedupe. Payment webhook HMAC, replay deduped, amount mismatch never credits.
- **Idempotency** (send/template/reply/campaign create+send/test-send/retry/
  media/interactive/catalogue): same key+body replays, different body 409,
  tenant-scoped, 10 concurrent same-key = one execution (in-process).
- **Injection**: SQL-ish strings stored literally; pg queries parameterised
  (`$1` placeholders; table/column names only from internal entity defs — no
  user-controlled keys reach stored rows, grep-verified). `__proto__` safe.
  XSS payload served as inert JSON with CSP/nosniff; web is React with **no
  `dangerouslySetInnerHTML`/`innerHTML`/`eval`** and no user-data `href`/`src`.
- **CSV**: contacts export now neutralises formula injection (`= + - @ \t \r`
  prefixed), RFC4180 quoting, opt-in source required on import, Indian-mobile
  normalisation. (Reports export still has a hole — BUG-13.)
- **Uploads**: storage key server-generated (`tenant/project/uuid`), filename
  sanitised (basename, control chars, length), mime allowlist + WhatsApp size
  limits, quotes stripped in multipart. (Caveats — BUG-7.)
- **Body limits**: 1 MB cap, multi-MB reliably 413 (drain-and-discard),
  malformed JSON 400, non-object JSON 400.
- **Login throttling**: 5 failures → 429 for 15 min, case variants share lock.
- **Logger redaction**: token/secret/password/apiKey/cookie/databaseUrl keys
  and secrets inside string values (query params, Bearer, URL credentials).
- **Production boot guard**: refuses dev-default secrets, missing
  DB/Redis/Meta ids, non-https public URL, empty CORS, demo seed, dev mode.
- **Wallet/billing**: double-spend blocked, balance never negative, duplicate
  payment reference cannot re-fund, cross-provider webhook cannot settle.

## Bugs / risks (severity, reproduction, fix)

### High

**BUG-1 — Any tenant can claim any `phoneNumberId`/`wabaId`; duplicates allowed → webhook misrouting + Postgres persist poisoning.**
`POST /projects/:id/meta` (`src/app.ts:500`) sets `wabaId`/`phoneNumberId`/
`displayPhone` verbatim: no format check, no uniqueness check, no proof the
tenant owns the number. Webhook routing is `projects.find(p =>
p.phoneNumberId === id)` (first match in insertion order). Reproduced
locally: attacker claims `111222333`, victim then claims the same id — both
200. Whoever's project was created first receives the inbound messages, so
pre-claiming a future client's number (ids are not secret) hijacks their
inbox/flow replies; same for `wabaId` (template-status + quality updates).
Worse in Postgres mode: `phone_number_id` is `unique` in
`db/migrations/001_init.sql`, so the duplicate makes every subsequent
`persistStoreToPg` batch fail on the dirty row (hashes only clear after a
fully successful batch) — **all mutating requests platform-wide return 503
`persistence_failed` until restart**, while in-memory reads show unpersisted
state. Any other unique-violation (template name+language, product SKU,
contact wa_id, invoice number) triggered cross-process has the same poison
effect. Fix: validate id format; reject duplicates with 409 in app layer for
both ids (+ DB unique on `waba_id`); only set these via verified embedded
signup (token proves ownership) or verify with the supplied token before
saving; make persist failure isolate/quarantine the offending row instead of
blocking all writes.

**BUG-2 — Env `META_ACCESS_TOKEN` fallback turns BUG-1 into live send-as-anyone.**
`MetaSendService.clientFor` falls back to the platform env token for any
project that has a `phoneNumberId` but no own token. Combined with BUG-1, any
registered tenant who types in the platform's (or another client's)
phone-number-id gets a live Meta client: send messages, sync templates,
download media, push catalog — as that number, billed to their own wallet
only at placeholder rates. Reproduced locally: `clientFor({phoneNumberId:
'someone-elses-number'})` returns a live client when env token set. Unknown
whether staging sets `META_ACCESS_TOKEN` — verify. Fix: remove env fallback
in multi-tenant mode; production guard should refuse/warn on
`META_ACCESS_TOKEN`; bind a token to the exact phone/WABA it was verified for.

**BUG-3 — Platform-admin is "whoever registers the listed email first"; no email verification.**
`requirePlatformAdmin` checks `auth.email ∈ PLATFORM_ADMIN_EMAILS`;
registration is open and emails are never verified. If the owner email in
that env var is not yet registered in the production DB (fresh deploy, DB
reset, typo'd second admin email), anyone who registers it becomes platform
admin: approve own payments (mint wallet credit), assign premium plans,
suspend other tenants. Fix: platform-admin flag on the user row seeded
out-of-band, or block registration of admin-listed emails + verify email
ownership before admin rights apply.

### Medium

**BUG-4 — Rate limiting is login-only, per-email, in-memory.**
No limits on register (tenant spam, scrypt CPU), password-reset request
(email bombing + see below), invite accept, webhook, send, campaign,
media upload. Login lock is per-email only: credential stuffing across
accounts unthrottled, anyone can lock a victim out for 15 min with 5 bad
attempts, failure map grows unbounded, resets per instance/restart, and
unknown-email skips scrypt so timing enumerates registered emails.
Password-reset mints a new live token per request without invalidating prior
ones (reproduced: 2 live records after 2 requests). Fix: per-IP + per-account
limits (proxy or app), dummy-hash verify for unknown emails, invalidate prior
reset tokens, cap map sizes, shared store (Redis) before multi-instance.

**BUG-5 — JWT role/tenant trusted for full 1 h; demotion/suspension not effective.**
Most routes never re-check the user row. Reproduced: owner demoted to agent
in store → old token still passes owner/admin `/audit` (200); suspended
tenant can still log in and read everything (200) — only sending is gated.
Deleted/disabled user (no such feature yet) would keep access too. Fix:
check user existence/role + tenant status per request (cheap in-memory), or
token-version claim bumped on role/suspension change.

**BUG-6 — Session tokens in `localStorage` + no web security headers.**
Access token and 30-day refresh token in `localStorage`
(`web/src/api.ts`); staging web sends no CSP/`X-Frame-Options`/HSTS (no
`web/public/_headers`; nginx config also sets none). React escaping makes XSS
unlikely today, but any future XSS/third-party script (Facebook SDK is loaded
for embedded signup) = full 30-day session theft, and the dashboard is
frameable (clickjacking). Fix: add `_headers` (CSP allowing
connect.facebook.net + API origin, frame-ancestors 'none', HSTS,
Referrer-Policy, Permissions-Policy) and same in nginx; longer term httpOnly
refresh cookie / BFF.

**BUG-7 — Media upload/download gaps.**
(a) Mime type trusted from client, no magic-byte sniffing — a mislabelled
file goes to Meta/storage as-is. (b) Base64-in-JSON + global 1 MB body cap
means >~750 KB media can never upload despite 5–100 MB WhatsApp limits in
`media.service.ts` (functional blocker for selling media). (c) Default
in-memory storage unbounded, no per-tenant quota/rate limit; agents can
upload. (d) `downloadInbound` any role, arbitrary media id (scoped only by
project token); `downloadMedia` fetches whatever URL Meta's response contains
**with the Bearer token attached** and no host allowlist, buffering the whole
body before the size check — SSRF/token-leak/memory risk if that URL is ever
attacker-influenced. Fix: sniff magic bytes, multipart/streaming upload with
route-specific cap, storage quotas, owner/admin for download, allowlist
`*.facebook.com`/`*.fbsbx.com` hosts, stream with byte cap.

**BUG-8 — Idempotency store unbounded and process-local.**
No TTL/eviction (rows + stored responses grow forever), key not bound to
acting user (agent can replay owner's stored response within tenant),
concurrency guard is an in-process map — two API instances can both execute
the same key (DB unique index exists but code doesn't insert-first). Not
applied to bookings create, billing orders/topup, campaign pause/resume/
cancel, contacts create — double-submit duplicates those. Fix: TTL cleanup,
user-scope keys, insert-first with unique constraint, extend coverage.

**BUG-9 — API legal pages are stale drafts; API `/data-deletion` is 401.**
Staging API serves short "DRAFT FOR OWNER REVIEW / [OWNER TO CONFIRM]"
privacy/terms (hardcoded in `src/app.ts`) while the web serves full versions;
API `/data-deletion` returns 401. If Meta app review was given API-domain
URLs, reviewers see draft text / a login error. Fix: serve the same final
pages on both hosts (or redirect API→web), add public `/data-deletion`,
confirm support email, remove draft wording before review.

**BUG-10 — All production protections key off `NODE_ENV=production` being set.**
If Render env misses/misspells it: boot guard skipped, dev-default secrets
accepted, demo seed runs (`SEED_DEMO !== 'false'`), `/flows/simulate` enabled
for owner/admin (fabricate inbound + trigger flow replies), CORS `*`,
`DEV_MODE` honoured. Could not verify staging env read-only; staging CORS
behaviour suggests `CORS_ORIGINS` is set, which is a good sign but not proof.
Fix: verify Render env explicitly; safer defaults (simulate/seed opt-in only,
guard also triggers when `DATABASE_URL` is non-local).

**BUG-11 — pg-sync architecture limits (documented, still a launch risk).**
In-memory store + dirty-row write-through, row-level last-writer-wins,
deletions never propagate, worker reload-before-job races API writes, wallet
balance re-derived order-sensitively on worker reload (comment in
`app.ts:createContextAsync`). Fine for one API + one worker at pilot scale;
unsafe for multi-instance API. Also `processedMetaMessageIds`, login-failure
and idempotency maps are process-local. Fix before scaling: real async
repository with row locking / unique-constraint insert patterns.

**BUG-12 — Tests and load script inherit the shell environment.**
`test/helpers.ts` and `scripts/load-test.ts` spread `...process.env` into
config: with staging `REDIS_URL` exported, tests/load connect to real Redis
(BullMQ); with `META_ACCESS_TOKEN` exported, sender goes live for non-demo
numbers. This audit ran load with `env -i`. Fix: explicit minimal env in
helpers/scripts (force `REDIS_URL`/`DATABASE_URL`/`META_ACCESS_TOKEN` unset).

**BUG-13 — Agent read access to financial/team data (inconsistent).**
Reproduced: agent gets 200 on `/billing`, `/billing/orders`, `/wallet`
(full ledger), `/users` (all emails/roles), `/jobs`, `/media/assets`,
`/reports/summary`, `/campaigns`, `/templates`, `/products`, `/dashboard` —
while contacts export, campaign recipients, preview and audit were
deliberately made owner/admin-only. May be intended for tiny teams; decide
explicitly, especially wallet/billing.

### Low

**BUG-14 — Wrong-typed JSON still 500s on some auth routes.** Reproduced:
`POST /auth/password-reset/request {email:123}` → 500,
`POST /auth/refresh {refreshToken:123}` → 500,
`POST /users/invites {email:123}` → 500. Generic body, no leak, but pollutes
error monitoring. Fix: `typeof` guards in `auth.service.ts` (register/login
already have them).

**BUG-15 — Reports CSV formula injection via `timezone` param.**
`reports.service.ts` `csvCell` lacks the formula prefix that contacts export
got. Reproduced: `GET /reports/export.csv?timezone==2+5+cmd` →
`meta,timezone,=2+5+cmd,...`. Self-inflicted (owner/admin exports own file),
hence low, but reuse `csvEscape` from `contacts-csv.ts` everywhere.

**BUG-16 — Webhook replay/verify hardening leftovers.** Verify token compared
with `===` (not constant-time). Template-status replay guard is
process-lifetime only and keyed on whole-body hash (re-serialised replay
bypasses; lost on restart/PG reload). Quality/account updates have no
dedupe. Zero/missing timestamps fail open (dedupe-bounded, accepted).
Fix: durable event ledger, constant-time compare.

**BUG-17 — Graph API path injection via stored ids; app secret in URL.**
`phoneNumberId`/`wabaId`/`catalogId`/`mediaId` interpolated into Graph paths
unencoded — an id containing `../` or `?fields=` reaches other Graph edges
with the tenant's (or env, BUG-2) token. Embedded-signup code exchange puts
`client_secret` in the query string (app logger redacts it; proxies/other
logs may not). Fix: `encodeURIComponent` every id segment + numeric-id
validation (BUG-1 fix covers most), POST body for code exchange.

**BUG-18 — Misc hardening.** JWT `alg` header unchecked (harmless: HMAC
always HS256) and `exp == now` accepted; password policy 8 chars, no max
length (1 MB password = scrypt CPU, sync hashing blocks event loop);
`readBody` drains up to ~65 MB before destroying socket and server sets no
explicit header/request timeouts (slowloris surface, partly mitigated by
Render/Cloudflare); invite token stays in URL hash/history after accept
(reset link token in query); `http.request` logs full URL (secret-looking
params redacted, but search terms/PII in query are logged); SPA fallback
returns 200 HTML for missing assets, masking broken deploys; single 221 kB
JS chunk (67 kB gzip) with no route splitting — fine now, watch growth.

## Test-coverage gaps by module

139 tests, mostly HTTP integration through `test/helpers.ts` (in-process,
mock Meta). Strong: auth/isolation/roles, webhook+wallet, campaigns,
billing ops, flow, CSV/reports, template/catalog sync (mock), media
(mock), onboarding (mock Graph), queue dead-letters, pg-sync unit pieces
(fake pool), deploy guard, Team A/C negative suites.

Gaps:
- **Web UI: zero tests** (no test script in `web/package.json`; 1,664-line
  `App.tsx` + `api.ts` + embedded-signup untested except signup parsing via
  backend test). No e2e/browser test of login→dashboard→inbox.
- **Live Postgres**: no real-DB test — migrations up/down, unique-violation
  behaviour (BUG-1 poison), pool exhaustion, concurrent API+worker persists,
  backup/restore drill on a real dump, PITR.
- **Live Redis/BullMQ**: worker crash mid-campaign, duplicate job execution,
  delayed reminder/review timing across restarts, Redis auth/TLS.
- **Live Meta**: real webhook delivery/retries, template approval lifecycle,
  media up/download, Meta 429 handling, embedded-signup exchange, quality
  webhooks with real payloads. (Blocked on Meta verification/app review.)
- **Payments/email/storage providers**: only HMAC contract + mocks; no real
  provider, SMTP/SES/Resend delivery, or S3/R2 round-trip tested live.
- **Processes**: `main.ts`/`worker.ts` boot, graceful shutdown, seed
  idempotence, `migrate.ts` against a fresh DB — untested.
- **Security regressions missing**: duplicate phone/WABA claim (BUG-1),
  env-token fallback (BUG-2), platform-admin email registration (BUG-3),
  agent financial reads (BUG-13), reports-CSV formula (BUG-15), wrong-typed
  auth fields (BUG-14), demotion/suspension token validity (BUG-5).
- **Performance**: load test covers dashboard+simulate only; no campaign
  fan-out, CSV import of thousands, inbox with large history, or PG-backed
  load. No coverage instrumentation (`node --test` without `--experimental-
  test-coverage` reporting in CI; no CI config in repo).

## Recommended fix order

1. BUG-1 + BUG-2 (number-claim verification/uniqueness, kill env-token
   fallback, persist-poison isolation) — before any second real tenant.
2. BUG-3 (platform-admin seeding) + verify Render `NODE_ENV`/env (BUG-10)
   and whether `META_ACCESS_TOKEN` is set on staging.
3. BUG-9 legal pages (Meta review), BUG-6 web `_headers`.
4. BUG-4 rate limits, BUG-5 token revocation checks, BUG-13 agent reads
   decision, BUG-12 test env isolation.
5. BUG-7 media path, BUG-8 idempotency TTL/coverage, then low items +
   regression tests for every fix above; live PG/Redis/Meta drills when
   Meta approval lands.
