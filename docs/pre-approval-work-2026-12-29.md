# Pre-Meta-Approval Work — 2026-12-29

Checkpoint notes per team. Append-only: add your section, don't rewrite others.
No push/deploy/secrets/live sends in this round; mock mode until Meta
Business Verification + App Review pass.

## Team A — demo tenant seed + day-1 template/flow packs (dental/boutique/salon)

Done:

- **New `src/modules/day1-packs.ts`**: JSON-shaped `DAY1_PACKS`
  (dental/boutique/salon; each = 3 vertical templates on top of the generic
  pack, flow record, saved replies, sample settings/products, audience tags,
  guided-demo talk track, `sampleNote`), `validateDay1Pack` /
  `parseDay1Pack` (name/category/STOP/sequential-`{{n}}`/param+sample match/
  no generic collision/known flow steps — all checked before any write), and
  idempotent `importDay1Pack(deps, project, verticalOrPack, opts)`:
  re-import creates nothing and never resets template status/body, flow,
  saved replies or products. Templates start `pending`; demo self-approval
  requires `mockDemo: true` + explicit names and throws for a real import;
  sample settings need `mockDemo` or `ownerConfirmedSettings`; sample
  products are opt-in. Audit-logged as `day1_pack.imported`.
- **Salon pack is new**: Haircut/Colour/Facial/Bridal Trial/Beard Trim sample
  services, `rebook_reminder_offer` (marketing) /
  `package_balance_reminder` (utility) / `bridal_enquiry_followup`
  (marketing), bridal/weekend/aftercare saved replies, sample products,
  `rebook-due`/`bridal`/`package` tags. It is an importable pack, **not** a
  third seeded project (seeded counts/wallet/reports unchanged).
- **`src/seed.ts` rewired** to seed dental+boutique through `importDay1Pack`
  (mockDemo, sample settings/products, `cleaning_due_reminder` /
  `new_collection_alert` demo-approved; generic approvals as before, pending
  states preserved in both projects). New pending vertical templates appear
  (`post_treatment_care`, `winback_checkup_offer`,
  `stitching_ready_reminder`). Flow names now carry "(Demo)"; flow map key
  now equals `flow.id` (was two different ids). Seed return gains
  `day1Packs: { dental, boutique }`. Second `seedDemo()` still returns null
  and duplicates nothing (asserted with full count/wallet snapshot).
- **Mock labelling** verified in tests + docs: "(Demo)" business/flow names,
  `demo-` phone/WABA ids, no Meta token, "… Demo" contacts with
  `demo-seed` opt-in source, `example.com` review links, "(Sample demo)"
  timings.
- **Docs**: `docs/demo-tenant-script.md` (seed-via-packs, mock-labelling
  checklist, salon variant §I, existing screenshot backups referenced:
  `docs/ui-polish-screenshots/desktop-{flows,templates,inbox,bookings,campaigns}.png`
  + mobile twins, `screenshots-wave5/desktop-inbox-saved-replies.png`);
  `docs/template-pack-tamil.md` §5 (pack table, validation, pending honesty).
- **Tests**: new `test/preapproval-demo-packs.test.ts` (6 tests: pack
  validation/JSON round-trip, rejection cases, salon import pending +
  no-sample-by-default + idempotent + approval-state survival, opt-in
  guards, seed richness/mock-labelling/no-op re-seed, salon guided demo
  hi→price→book→Facial booking through the flow engine) — 6/6 pass.
  Targeted neighbours wave3/wave5/flow/slice2/auth-csv-reports pass;
  `npm run typecheck` clean. One unrelated failure seen in
  `test/stage3.test.ts` (`fakePool: unhandled query: select name, checksum
  from schema_migrations`) — migrations area (Team B), untouched by Team A
  files; flagged for the parent, not fixed here.

Gaps / next (not done, by scope):

- No HTTP route or UI button for pack import yet (`importDay1Pack` is the
  onboarding/seed entry point; a route + project-creation picker is a later
  slice — would touch `src/app.ts` / web UI owned by other teams).
- No fresh screenshots captured (no live browser in this round); existing
  captures referenced in the demo script — re-verify they match current UI
  before a client demo, especially after Team D polish.
- Pack trigger keywords (e.g. salon "bridal", boutique "collection") are
  guided-demo cues only; the live engine stays settings-driven with generic
  hi/price/book/location/human/STOP. Documented in code + docs; don't sell
  extra triggers until the engine reads flow definitions.
- Tanglish template bodies still need Meta category/approval judgement per
  client (budget marketing where the pack says marketing); Tamil-script
  variants from `template-pack-tamil.md` §2 are not yet pack entries.
- Suggested settings still need owner-confirmed real prices/location/review
  link per client before live use — enforced by opt-in guard, but the
  onboarding checklist step is a process item, not code.

## Team C — Media S3/R2 + email provider + Invoice/GST/rates config

Scope only: storage/email/billing/config backend. No push/deploy/secrets/
signups/live sends; no `App.tsx`/styles touched (backend data surface only,
UI can consume the new fields when Team D is ready).

### Already present (verified, kept)
- SDK-free SigV4 S3 adapter (`src/modules/storage.service.ts` +
  `src/core/sigv4.ts`), Resend-style HTTP + SES v2 email, milli-paise rates
  with `META_RATES_VERIFIED` warning in billing/alerts/campaign preview.

### Completed
- **Storage**: `STORAGE_PROVIDER=memory|s3|r2` (memory = safe fallback, no
  network/keys). `r2` requires `S3_ENDPOINT`; R2 endpoint defaults signing
  region to `auto` (was `ap-south-1`, which R2 SigV4 would reject).
  Path-style endpoint URLs (R2/MinIO), AWS virtual-hosted otherwise,
  optional `S3_SESSION_TOKEN` signed header, `delete()` on S3 + memory
  (optional on `MediaStorage`), 404-on-get = null, secret-free
  `storageStatus(config)` with non-durable warning.
- **Email**: mock default (`console`/`none`, `delivered:false`).
  `EMAIL_PROVIDER=http|resend|ses|smtp` env-gated; Resend provider now
  reports `resend`, html/replyTo supported across http/ses/smtp.
  New SDK-free SMTP (`SmtpEmailProvider`): EHLO, STARTTLS (required by
  default), implicit TLS option, AUTH LOGIN, credentials refused over
  plaintext (unless `SMTP_ALLOW_INSECURE_AUTH=true`), header-injection
  stripping, dot-stuffing, per-reply timeout, credentials never in errors.
  Secret-free `emailStatus(config)`. Production guard now flags incomplete
  live email/storage config instead of only invalid provider names.
- **GST toggle**: `BILLING_GST_MODE=invoice_only` (default, safe — wallet
  debit ex-GST, GST on invoice breakup only) vs `wallet` (debit
  rate+GST). Config derives `walletDebitRatesPaise`; wallet, campaign
  cost/balance-check and preview all use debit rates so preview == debit
  in both modes. Ledger reason + billing `gstMode`/`gstInWalletDebit`/
  `gstNote` + campaign preview `gstMode`/`unitCostExGstPaise` surface it.
  Invalid mode falls back to `invoice_only` and fails the prod guard.
- **Rates verified**: `GET /billing` now also carries `ratesVerified`
  alias, `walletDebitRatesPaise`, `invoiceSeller` summary alongside the
  existing `metaRatesVerified` + warning (still `false` by default —
  Karuna must verify Meta India pricing before charging).
- **Invoice polish**: every order response (create/list/reference/
  approve/reject, billing view) carries `invoice`: document type
  (`proforma_invoice` / `payment_receipt` / `tax_invoice` only when paid
  + `INVOICE_SELLER_GSTIN` set), seller/buyer, line items, GST-inclusive
  breakup (`subtotalExGstPaise`, `gstAmountPaise`, CGST/SGST/IGST —
  null while `INVOICE_GST_SPLIT=undetermined`), Indian-format totals,
  honesty notes. Breakup always sums to charged `amountPaise`.
- **Docs/env**: `.env.example`, `docs/env-checklist.md`,
  `docs/billing-operations.md` updated with all new vars + failure modes.

### Tests
- New `test/preapproval-storage-email-billing.test.ts` (9 tests, mocked
  fetch + scripted fake SMTP socket, zero network): R2 SigV4
  put/get/delete, memory fallback/status, Resend html/reply_to, SMTP
  STARTTLS+AUTH+dot-stuffing+injection, plaintext-credential refusal,
  GST both modes incl. actual wallet debit, breakup sums/splits, billing
  API surface + tax-invoice transition, production guard flags.
- Targeted run: new file + slice3-billing-ops + wave2-backend + stage4 +
  webhook-wallet = **58/58 pass**; `npm run typecheck` clean.

### Still needs Karuna / external (not done, by design)
- Choose + create R2/S3 bucket and keys, set `STORAGE_PROVIDER` on host;
  live put/get against the real bucket untested (mocked only).
- Choose email provider + verified sender domain (SPF/DKIM); live SMTP/
  Resend/SES send untested (mocked only).
- Verify Meta India rates, then `META_RATES_VERIFIED=true`.
- CA/owner decisions: GST recovery mode (`invoice_only` vs `wallet`),
  seller GSTIN/state, `INVOICE_GST_SPLIT`, wallet-topup GST treatment;
  buyer GSTIN/state capture not built yet (invoice buyer fields null).

## Team B — Postgres migration clone test + backup restore drill + CSP/Embedded Signup

Scope only: migrations/runner, backup drill, CSP/headers. No push/deploy/
secrets/live sends/prod DB touch. App.tsx/styles, seed, billing/config
untouched (one CSP constant added to API `SECURITY_HEADERS`).

**Honest limit:** this VM has no Postgres at all (checked: `psql`,
`pg_dump`, `docker`, `postgres`, `initdb`, `pg-mem` all absent), so **no
live clone was run here**. What was done instead: static SQL audit harness
+ stateful fake-pool runner tests (`test/preapproval-migrations-csp.test.ts`,
9 tests) and a guarded real-Postgres clone script for staging/owner.

### Bugs/gaps found and fixed

1. **Compose boot crash (migration clone):** `docker-compose.yml` mounts
   `db/migrations` into Postgres `docker-entrypoint-initdb.d` (applied on
   first boot, no `schema_migrations` rows), then the API runner re-applied
   `001_init.sql`, which was **not idempotent** → `relation "tenants"
   already exists`. Fixed: 001 now `IF NOT EXISTS` on all 13 tables + 13
   indexes, so re-applying 001–011 anywhere is a no-op (caveat documented
   in-file: a same-name table with different shape is skipped, drift is
   caught by runner checksums below).
2. **007 re-apply could resurrect suspended tenants:** backfill
   `UPDATE tenants SET subscription_status='active' WHERE plan_assigned_by
   IS NULL AND trial_ends_at IS NULL` had no status guard. Added
   `subscription_status='trial'` (registration always sets
   `trial_ends_at`, so new trials were already safe).
3. **Runner races / half-applied schema / silent drift** (`src/migrate.ts`):
   whole run now in one transaction under `pg_advisory_xact_lock` when the
   pool can hand out a client (real `pg` Pool; API+worker booting together
   serialise, failure rolls the set back). SHA-256 checksum recorded per
   applied file and verified every run — editing an applied migration is a
   loud boot failure; legacy NULL-checksum rows backfill from current
   files on first run (that run trusts current files for legacy rows).
   Filename shape validated (`NNN_snake_case.sql`, unique prefix).
4. **Backup drill restored over the live DB:** docs + `--pg` printout said
   `pg_restore --clean -d "$DATABASE_URL"`. Now clone-first everywhere
   (`docs/backup-restore.md` rewritten with drill log/RTO table, secrets
   pairing warning, row-count spot checks).
5. **Snapshot verify was checksum-only** (`src/modules/backup.service.ts`):
   new `verifySnapshotIntegrity()` — version/shape, duplicate keys (restore
   used to silently overwrite), wallet ledger **sum == recorded balance**
   per project, tenant/project/contact/conversation referential integrity.
   Restore deep-clones rows (no aliasing the caller's snapshot).
   `npm run backup:smoke -- --verify-file=<snapshot.json>` verifies a file,
   non-zero exit on failure (smoke-tested incl. tampered file).
6. **Self-hosted web had no CSP at all:** `web/nginx.conf` sent zero
   security headers (Pages `_headers` was good). Nginx now mirrors the
   `_headers` block, repeated inside `/assets/` (nginx `add_header`
   inheritance drop), test asserts the two CSPs stay byte-identical.
   Caveat in-file: a self-hosted API on another origin must be added to
   `connect-src` in **both** files or the UI cannot call the API.
7. **CSP audit (Pages `_headers`, already close):** added
   `https://staticxx.facebook.com` to `img-src` (SDK assets). Everything
   else was already minimal and is now pinned exactly by tests:
   script-src `self`+connect.facebook.net+staticxx (no unsafe-inline/eval;
   legal pages verified script-free), frame-src www/web/staticxx
   facebook.com, connect-src self+Render API+api.akspira.in+graph/www/
   connect.facebook.com, COOP `same-origin-allow-popups` (FB.login popup
   keeps opener/postMessage), no COEP, frame-ancestors/object-src `none`,
   only wildcard is `*.fbcdn.net` images. Merchant `image_url` hosts are
   deliberately **not** blanket-allowed — catalogue images must be
   fbcdn/self-hosted or widen per-host with a named need. API headers stay
   `default-src 'none'` + new strict COOP `same-origin` (API opens no
   popups; the web app is the one that needs allow-popups).

### New clone test for staging/owner

`npm run migrate:clone-check` (`scripts/migration-clone-check.ts`): requires
`CLONE_DATABASE_URL`, refuses if it equals `DATABASE_URL` (host+db) or the
DB name doesn't look like scratch/clone/test (override flag exists), runs
migrations twice (second must apply nothing), prints table inventory +
`schema_migrations` checksum status. Guardrails unit-tested; script itself
not run against any real DB here. **Owner/staging still needs to run:**
fresh-clone check + one full restore drill (docs/backup-restore.md steps
1–8) and record RTO in the drill log before first paying client.

### Verification

- `test/preapproval-migrations-csp.test.ts`: 9/9 pass (statement-level
  idempotency audit of 001–011, schema inventory == pg-sync `ENTITY_DEFS`
  23 tables, FK/ALTER order, tenant_id coverage, runner txn/lock/checksum/
  drift/legacy-backfill, clone guardrails, backup integrity
  wallet/duplicate/orphan/deep-clone, CSP exact allowances + nginx parity +
  API strictness, drill docs).
- Targeted regressions: pg-queue, wave4, slice3, wave5, stage4, team-c
  authz, wave3 — 75/75 pass. `npm run typecheck` clean.
  `npm run backup:smoke` (+`--out`, `--verify-file` good/tampered) OK.
- Not verified: real Postgres apply/restore, nginx config syntax via
  `nginx -t` (no binary; config generated from `_headers` CSP + parity
  test), live FB.login popup under CSP (needs Meta-approved app + browser).

## Team D — UX/security/performance gaps + load test + monitoring/alerts + Render sleep wake handling

Scope honoured: no push/deploy/secrets/live sends; seed/migrations/
billing/storage files untouched. No screenshot harness exists in-repo
(no Playwright/Puppeteer), so no screenshots — web build + unit tests
are the verification; a visual check of the waking banner on a phone
is still recommended after deploy.

### Gaps found

- **Cold start looked like a broken app:** every API request aborted at
  20s, but a sleeping Render free instance commonly needs 30–60s to
  wake — first login after idle always timed out with no explanation.
  Refresh-token fetch and logout fetch had **no timeout at all** (could
  hang the shell/logout forever on a sleeping server). Raw browser
  errors ("Failed to fetch") leaked into the UI.
- **`/ready` could hang:** store/queue checks were unbounded and
  sequential — a wedged Postgres/Redis would hang the probe itself
  instead of answering 503. No `HEAD /ready` (monitors got 401), no
  uptime/duration detail to tell "just woke" from "crash loop".
- **No correlation id:** user-reported errors could not be matched to a
  log line; `http.request` logged the full URL incl. query string
  (webhook verify tokens ride in the query — redactor covered it, but
  pathname-only is safer) and no latency.
- **Poll pile-up:** inbox polled every 5s regardless of in-flight
  requests — during a wake that stacks requests against a booting
  server. Shell + dashboard also fetched identical GETs concurrently.
- **No error boundary:** a render crash = blank white page.
- Bundle: app chunk 152.6 kB + react 140.9 kB (~88 kB gzip JS total),
  single-file `App.tsx` (3,284 lines) — route-level lazy splitting
  needs a page-module refactor, deferred (see below).

### Completed

- **Wake/retry API client** (`web/src/wake-retry.ts` pure policy +
  `web/src/api.ts`): requests slower than 3.5s fire
  `akspira:server-waking`; shell + login show a fixed
  "Waking the server… first load can take up to a minute, no need to
  tap again" banner (`role=status`, spinner respects
  `prefers-reduced-motion`); offline state wins over waking
  (online/offline listeners). Per-attempt timeout 20s → 45s so one
  attempt rides out a normal wake. **Automatic retries bounded
  (max 3 attempts, 1.5s/4s backoff) and only for idempotent GET/HEAD**
  on network/timeout/502/503/504 — mutations, login and refresh-token
  rotation are never auto-replayed; offline fails fast. Friendly
  plain-language network errors (mutations: "nothing was confirmed;
  check before trying again"). Login screen pings `GET /health` on
  mount (`wakeServer()`, deduped/bounded/silent) so the instance wakes
  while the user types. Refresh fetch now bounded at 45s, logout at
  8s (local logout regardless). Identical concurrent GETs deduped
  in-flight only (no stale cache after mutations).
- **Health/ready detail** (`src/app.ts`): `/health` adds
  `uptimeSeconds` + `time` (liveness only, still no dependency checks,
  no env/tenant data); `/ready` adds `durationMs`, `uptimeSeconds`,
  `checkedAt`, supports `HEAD`, runs store+queue checks **in parallel
  with a 3s per-check budget** (`READY_CHECK_TIMEOUT_MS`) answering
  coarse `down` / `down: timeout` (detail only in server logs).
- **Request correlation:** server-generated `x-request-id` on every
  response (client-supplied ids never echoed), `requestId` in error
  bodies incl. `persistence_failed`, CORS
  `access-control-expose-headers: x-request-id`, web UI shows short
  `ref xxxxxxxx` on 5xx; `http.request` logs requestId + pathname
  only + `ms`.
- **UX/perf:** inbox poll skips while a poll is in flight / tab hidden
  / offline; React error boundary with recoverable reload screen (no
  stack/data shown); `index.html` preconnects to the Render API origin
  (update alongside `_headers` connect-src if `VITE_API_BASE` moves);
  Vite `target: es2020`, no prod sourcemaps. Build after changes:
  app 153.8 kB, react 140.9 kB, css 28.7 kB (~89 kB gzip JS).
- **Monitoring:** `scripts/uptime-check.ts` (`npm run uptime-check`,
  `--api/--web/--wake-budget-seconds/--json`, exit 0/1/2) checks
  `/health` through a 90s wake budget (distinguishes asleep vs down,
  flags `wokeFromSleep`), `/ready`, and web `/privacy` (body must look
  like the legal page, not SPA fallback); HTTPS required except
  localhost; no secrets. `docs/monitoring-and-alerts.md`: hosted-monitor
  setup (5-min interval, 60s timeout, alert after 2 failures),
  keep-alive/Render-terms caution for owner decision, 5-minute alert
  runbook, not-yet-monitored list (worker, Meta webhooks, log alerts,
  synthetic send).
- **Load test:** script now reports status counts, mean, per-endpoint
  latency. Runs recorded in `docs/load-test-results.md`: 500/20 →
  599 req/s, p95 46 ms, 0 errors (an earlier 233 req/s run coincided
  with parallel teams on the shared VM); 1,000/50 → 604 req/s,
  p95 237 ms, p99 707 ms, 0 errors, all HTTP 200. Still mock/
  in-process — not a staging capacity claim.

### Tests

- `test/preapproval-monitoring.test.ts`: 9/9 pass (wake-retry policy
  incl. mutations-never-retry + bounded + offline, friendly messages,
  GET dedupe, `/health` detail/no-store/no-secrets/HEAD, `/ready`
  detail/HEAD, hung-store `/ready` → 503 `down: timeout` inside the
  budget, requestId header/body match + spoof guard, uptime-check
  evaluation + runner with injected fetch).
- Regressions: stage5-deploy + auth-isolation + flow 12/12 pass.
  `npm run typecheck` clean. Web `npm run build` clean (tsc + vite).
- `uptime-check` verified against a locally booted API (health/ready/
  privacy all OK, exit 0, JSON mode OK). Live staging was **not** hit.

### Still needs Karuna / external (not done, by design)

- Create the hosted monitor account + alert channel (setup in
  `docs/monitoring-and-alerts.md`); decide keep-alive vs accept cold
  starts vs upgrade Render at first client.
- After next deploy: phone check of the waking banner (let the API
  sleep ~20 min, open the app, login) — no browser/screenshot harness
  available to this team.
- Deferred perf: route-level code splitting requires splitting
  `App.tsx` pages into modules (large refactor; do it as its own
  change with visual QA, not inside a parallel-team wave).
