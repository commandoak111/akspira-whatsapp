# QA — Security / Negative / Load (Team C, 2026-12-28)

Scope: security & negative testing only. No `src/`/`web/` changes by Team C;
bugs below are encoded as failing tests named `team-c BUG: …` for Team A /
coordinator to fix. No deploy, no real messages, no payments, no accounts
created outside the in-process test app.

## What was added

- `test/team-c-authz-injection.test.ts` — 16 tests
- `test/team-c-webhook-jwt-idempotency.test.ts` — 10 tests
- This document. (`scripts/` unchanged — existing load/backup scripts were
  run as-is.)

## Results summary

| Suite | Tests | Pass | Fail |
|---|---|---|---|
| Team C only | 26 | 18 | 8 (all intentional `BUG:` tests) |
| Full suite (`npm test`) | 126 | 118 | 8 (same Team C `BUG:` tests; pre-existing 100 all pass) |

Full-suite run duration 24.4 s. Parallel teams were editing `src/` during
this run (see webhook note below), so re-run at integration.

## What held up (passing tests)

- **Cross-tenant authz**: 28 read/write/delete-ish attempts by tenant B
  against tenant A contacts, project settings, Meta connect, media upload,
  onboarding, catalog, wallet, templates, campaigns (send/cancel/preview/
  recipients), products, billing order reference, bookings
  (get/cancel/complete/reschedule), conversations (get/patch/reply) and
  message send — all 400/403/404, no tenant A data in bodies, tenant A data
  verified intact afterwards. List/report/media/export surfaces filtered by
  tenant (cross-tenant `projectId` returns empty/zero, export contains no
  tenant A phone numbers). There are no DELETE routes at all
  (`DELETE /contacts/:id` → 404, contact intact).
- **Platform-admin boundary**: normal tenant owners cannot approve/reject
  billing orders, assign plans, or suspend tenants (403). Registration
  `plan: "premium"` is ignored (lands on starter trial); body-supplied
  `tenantId` never overrides JWT scope.
- **Role escalation (agent → owner/admin)**: 26 attempts (create
  project/user/invite, campaigns create/send/pause/preview/recipients,
  templates create/sync, contacts export/import/opt-in, wallet topup,
  billing order/approve/admin-assign, Meta connect, settings patch, product
  create, audit, reports export, flow simulate) — all 403.
- **Injection**: SQL-ish strings (`Robert'); DROP TABLE contacts;--`,
  `' OR 1=1 --`) stored/searched literally, no rows leaked/dropped.
  `__proto__` bodies do not pollute `Object.prototype`. XSS payload stored
  verbatim but served as `application/json` with `nosniff`,
  `Content-Security-Policy: default-src 'none'`, `X-Frame-Options: DENY`
  (web UI is React and uses no `dangerouslySetInnerHTML` — grep-verified).
- **Path traversal**: media storage key is server-generated
  `tenantId/projectId/uuid`; a `../../../../etc/passwd.png` filename cannot
  influence it. (Filename itself is stored verbatim — see BUG-6.)
- **Oversized/malformed**: 1.05 MB body → `413 body_too_large`; malformed
  JSON → `400 bad_json`; server stays up. (Multi-MB case — BUG-4.)
- **Login throttling**: 5 failures → 401 each, 6th → `429
  login_rate_limited`; correct password also blocked during lock; email
  case variants share the lock; other accounts unaffected.
- **Secret non-exposure in API**: `/me`, `/projects`, `/users`,
  `/dashboard`, `/billing` contain no `passwordHash`, no `scrypt:` values,
  no `metaTokenEncrypted`, no JWT secret. Password-reset request returns
  `{ok:true}` identically for existing/missing emails and never returns a
  token outside dev mode.
- **CORS**: with `CORS_ORIGINS` set, allowlisted origin is echoed, other
  origins get no `Access-Control-Allow-Origin`. (Empty allowlist = `*` in
  dev; production boot guard requires `CORS_ORIGINS`.)
- **Meta webhook HMAC**: missing, garbage, zeroed, wrong-secret,
  tampered-body, sha1-downgrade and truncated signatures all → 403, nothing
  recorded. Verify handshake rejects wrong token, echoes challenge for the
  right one. Valid event processed once; exact replay deduped by message
  id; event older than 7 days ignored as stale; unknown `phone_number_id`
  ignored (never lands in another tenant's inbox).
- **Future-dated webhook events** are now rejected as stale — this was
  failing when Team C first probed it and was fixed by a parallel team
  mid-run; the regression test passes against current `src/`.
  Zero/missing timestamps remain fail-open by design (comment in
  `webhook.service.ts`); message-id dedupe bounds the damage. Accepted
  risk, noted here rather than encoded as a failing test.
- **Payment webhook**: missing/bad HMAC → 401; valid `paid` credits wallet
  exactly once; replay returns `duplicate:true` with no second credit;
  amount mismatch recorded as `amount_mismatch`, never credited.
- **JWT**: tampered payload (role/tenant escalation), `alg=none` with empty
  signature, wrong-secret signature, and expired token all → 401.
- **Refresh tokens**: rotation works; reusing a rotated token → 401 and
  revokes the whole family (the replacement token also dies).
- **Idempotency**: same key + same body replays the stored response with
  exactly one message sent; same key + different body → 409; keys are
  tenant-scoped (same key in another tenant is independent); >200-char key
  → 400; 10 concurrent same-key sends create exactly one message with
  identical responses (in-process; see gaps).

## Bugs found (failing `BUG:` tests — fix in `src/`, then tests go green)

| # | Severity | Bug | Evidence | File hint / suggested fix |
|---|---|---|---|---|
| BUG-1 | Medium | **CSV formula injection** in contacts export: contact name `=2+5+cmd\|' /C calc'!A0` exported verbatim as a cell starting with `=`; opening the export in Excel/Sheets can execute formulas. Attacker path: anyone who can create/import a contact (or a customer whose WhatsApp profile name is later saved) → owner exports → spreadsheet. | Export line: `919333333333,=2+5+cmd\|' /C calc'!A0,,true,,…` | `src/modules/contacts-csv.ts` `csvEscape` — prefix cells starting with `= + - @ \t \r` with `'` (or tab). Check `reports.service.ts` export too. |
| BUG-2 | Medium | **Logger redaction incomplete**: `redact()` only matches keys containing `token\|secret\|password\|authorization\|pin\|code`. `apiKey`, `accessKeyId`, `cookie`, `databaseUrl` pass through, and secrets inside string values are untouched. Combined with `http.request` logging the full `req.url`, the Meta webhook verify token is written to logs in plaintext on every `GET /webhook?hub.verify_token=…`. | `redact({apiKey:'…',cookie:'session=…',databaseUrl:'postgres://u:p@h/db',path:'/webhook?hub.verify_token=…'})` returns all values unchanged | `src/core/logger.ts` (broaden key regex: `api[-_]?key\|access[-_]?key\|cookie\|database\|dsn\|session\|bearer\|credential`; scrub `key=value` patterns in string values) and `src/app.ts` (log pathname only, not query string). |
| BUG-3 | Medium-Low | **Template-status webhook replay**: no timestamp/dedupe on `message_template_status_update` (or quality updates). Replaying a captured, validly-signed `APPROVED` delivery after Meta later `REJECTED` the template flips it back to `approved`, so the platform will try to send with a rejected template. Requires a captured signed payload (e.g. leaked logs — see BUG-2 — or a malicious/compromised intermediary). | Test: APPROVED → REJECTED → replay APPROVED ⇒ status `approved` | `src/modules/webhook.service.ts` — dedupe template-status events (hash of payload / event id if present) and/or make status transitions monotonic with an event timestamp when Meta provides one. Same for `phone_number_quality_update`. |
| BUG-4 | Low-Medium | **Oversized body intermittently resets the connection instead of returning 413**: with a ~2 MB body, `readBody` throws mid-upload and the socket is reset; clients see `ECONNRESET`/`fetch failed` rather than `413 body_too_large` (observed ~1 in 3 attempts at 2 MB; reliable 413 at ≤1.05 MB). Retrying clients/proxies may treat this as a server fault. Test loops 5 attempts, so it is probabilistic, not flaky-pass by design intent — it should pass deterministically after the fix. | Probe: 2,000,000-byte body → 413, 413, `THREW (ECONNRESET)` | `src/app.ts` `readBody` — check `content-length` up front and/or drain-and-discard the rest of the body before responding; respond with `connection: close` after flush. |
| BUG-5 | Low-Medium | **JWT verify accepts tokens with missing/non-numeric `exp` and unknown roles**: `payload.exp < now` is false when `exp` is `undefined` or a string, so such a token never expires; `role:'superadmin'` is accepted (role-gated routes 403, but all non-gated routes work). Not exploitable without the signing secret today (server always signs proper claims), but it removes defence-in-depth if any other signer/key leak appears. | Correctly-signed no-`exp` token → `GET /me` 200; string-`exp` and `superadmin` role likewise | `src/core/jwt.ts` `verifyJwt` — require `typeof exp === 'number'`, numeric `iat`, and `role ∈ {owner,admin,agent}` (and check `alg === 'HS256'`). |
| BUG-6 | Low | **Media filename stored verbatim** (`../../../../etc/passwd.png` kept in the asset record, audit log, and passed to Meta multipart upload). Storage key is safe (server-generated), so this is not traversal today; risk is downstream consumers (S3 keys, downloads, `Content-Disposition`, log forging via newlines in filename). | `GET /media/assets` returns `filename:"../../../../etc/passwd.png"` | `src/modules/media.service.ts` `uploadOutbound`/`uploadResumable` — basename + strip path separators/control chars, cap length. |
| BUG-7 | Low | **Wrong-typed JSON fields return 500 instead of 400**: `null` body, numeric `email`, array `email`, numeric `waId`, object `name` all throw TypeErrors surfaced as `500 internal`. Also `tags:"vip"` silently becomes `["v","i","p"]`. 500s pollute error monitoring and can mask real faults; no data leak in the response body (generic message — good). | `POST /auth/login` body `null` → 500; `{"email":123}` → 500; contact `waId:123` → 500 | `src/app.ts` (reject non-object bodies) + service input validation in `auth.service.ts` / `contacts.service.ts` (`typeof` checks before `.trim()`/`.replace()`). |
| BUG-8 | Low | **Unbounded field sizes**: a 900,000-char contact name and 10,000 tags are stored and returned in full (within the 1 MB body cap). List/export responses can be inflated by a single record; repeated records = storage/bandwidth DoS by any authenticated user incl. agents. | `POST /contacts` name 900k + 10k tags → 201, stored verbatim | `src/modules/contacts.service.ts` (cap name ~200 chars, tags count/length) and audit similar free-text fields (template body, product fields, settings). |

## Observations (not encoded as failing tests — coordinator/owner to decide)

- **Agent read access**: agents can read `GET /billing`, `GET /wallet`
  (incl. full ledger) and `GET /users` (all teammate emails/roles). May be
  intended for a small team; flagging because campaign recipients, contacts
  export and audit were explicitly made owner/admin-only, so financial
  reads look like an inconsistency.
- **Login throttling shape**: per-email only, in-memory. No per-IP limit
  (credential stuffing across many accounts is unthrottled), an attacker can
  lock a victim's account for 15 min at will (5 bad attempts), the failure
  map grows unboundedly, and limits reset per instance/restart. Unknown
  email skips the scrypt verify, so response timing distinguishes
  registered emails (enumeration) despite identical error bodies.
- **Password reset**: no request throttling, and each request mints an
  additional valid token (previous unused tokens stay valid for their 1 h
  TTL — verified 2 live records after 2 requests). Invalidate prior tokens
  on new request.
- **Webhook verify token** compared with `===` (not constant-time) in
  `webhook.service.ts handleVerify`; low risk, easy to align with the HMAC
  paths. It is also logged via the request URL (BUG-2).
- **Idempotency store**: no TTL/eviction (unbounded growth), key not bound
  to the acting user (an agent can replay an owner's stored response within
  the tenant), and check-then-set is only atomic in-process — with
  Postgres/multi-instance API replicas, concurrent same-key requests on
  different instances can both execute. Needs a unique constraint +
  insert-first pattern before scaling out.
- **`processedMetaMessageIds`** and similar in-memory sets grow unboundedly
  in mock/in-memory mode.
- **Media upload vs body cap (functional)**: outbound media is base64 inside
  JSON, but the global body cap is 1 MB, so images/documents above ~750 KB
  can never upload despite WhatsApp limits of 5–100 MB in
  `media.service.ts`. Needs a higher cap for the media route or a real
  multipart/streaming upload before selling media features.
- **No rate limiting** on register, password-reset, webhook, send, or
  campaign endpoints (only login + broadcast pacing). A reverse-proxy limit
  (Caddy) or app-level limiter is needed before public exposure.

## Load test (mock, in-process)

Environment caveat: `scripts/load-test.ts` boots the API in the same
process, in-memory store/queue, mock Meta sends, loopback HTTP, one demo
tenant, alternating `GET /dashboard` and `POST /flows/simulate`. Numbers
say nothing about Postgres/Redis/Meta latency, TLS, or multi-tenant data
volume. Host: Node v24.22.1, 4 CPUs visible, ~8 GB RAM, shared with
parallel teams' test runs — treat as indicative, not a benchmark.

| Run | Requests | Concurrency | Errors | Elapsed | Req/s | p50 | p95 | p99 | Max |
|---|---|---|---|---|---|---|---|---|---|
| 1 (quiet) | 500 | 20 | 0 | 649 ms | 770 | 21 ms | 49 ms | 143 ms | 160 ms |
| 2 | 2,000 | 50 | 0 | 5,600 ms | 357 | 126 ms | 271 ms | 677 ms | 787 ms |
| 3 (parallel teams active) | 500 | 20 | 0 | 1,497 ms | 334 | 43 ms | 99 ms | 382 ms | 471 ms |

Zero errors in all runs. The 2.3× throughput spread between runs 1 and 3
at identical parameters is host contention, not code change. Even the
contended numbers are far above what a handful of pilot tenants generating
WhatsApp-paced traffic need; the real ceiling will be Postgres
write-through + Meta API, neither exercised here.

## Backup/restore smoke

`npm run backup:smoke` — **OK**. In-memory snapshot → JSON → restore →
verify round-trip on the seeded demo store:

```json
{ "ok": true,
  "counts": { "tenants": 1, "users": 1, "projects": 1, "contacts": 1,
    "conversations": 0, "messages": 0, "templates": 4, "flows": 1,
    "campaigns": 0, "bookings": 0, "campaignRecipients": 0,
    "refreshTokens": 1, "passwordResets": 0, "products": 2,
    "idempotencyKeys": 0, "mediaAssets": 0, "projectSettings": 1,
    "billingOrders": 0, "paymentWebhookEvents": 0 },
  "walletProjects": 1,
  "checksum": "3f5a9d70d186747cb6fe2f081661946a221ca357464cdcde90ca0c29e4820604" }
```

(Checksum differs per run — ids/timestamps are random.) This proves the
snapshot serialisation round-trips; it is **not** a Postgres backup drill.
The `--pg` path only prints the manual `pg_dump`/`pg_restore` commands; no
live database was touched.

## Remaining QA gaps (untested here)

- **Live Postgres**: pg-sync write-through under concurrency, migration
  rollback, connection-pool exhaustion, SQL injection against real queries
  (in-memory store can't prove parameterisation; code inspection shows
  `$1`-style placeholders in `pg-store.ts` and a table-name interpolation
  in `pg-sync.ts` from internal definitions only), backup/restore drill on
  a real dump, point-in-time recovery.
- **Live Redis/BullMQ**: queue durability, worker crash mid-campaign,
  duplicate job execution, reminder/review job timing, Redis auth/TLS.
- **Live Meta**: real webhook delivery/retries and signature format,
  template approval lifecycle, media upload/download against Graph API,
  rate-limit (429) handling from Meta, embedded-signup token exchange,
  phone-number quality/limit webhooks with real payloads.
- **Payments**: no real provider integrated; only the HMAC webhook contract
  was tested. Provider-specific signature schemes/timestamps untested.
- **Multi-instance behaviour**: login lockout, idempotency, dedupe sets and
  broadcast pacing are per-process; horizontal scaling breaks their
  guarantees (see observations).
- **Browser/UI security**: no live-browser XSS/CSRF/session testing of
  `web/` (API is Bearer-token, no cookies, so CSRF surface is minimal);
  token storage in the web app not audited here.
- **Load realism**: no soak test, no large-tenant data volumes (10k+
  contacts/conversations), no webhook burst, no slow-client/slowloris
  test, no TLS termination load.
- **Dependency/supply-chain**: `npm audit` not run as part of this task;
  no SAST/secret-scan of the repo.
- **Timing side channels**: login enumeration timing noted by code
  inspection only, not measured.
