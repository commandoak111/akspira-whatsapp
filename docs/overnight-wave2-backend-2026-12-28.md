# Wave2 BACKEND lane — Akspira WhatsApp (2026-12-28 overnight)

Scope honoured: `src/` + `test/` only (+ this summary). No live sends, no
secrets read, no signups. Baseline 139 tests → **153 pass / 0 fail**
(14 new in `test/wave2-backend.test.ts`), `npm run typecheck` clean.

## 1. Security highs

- **BUG-1 claim hijack / persist poisoning** (`src/modules/meta-ids.ts`, new):
  `POST /projects/:id/meta`, embedded-signup completion and catalog-id set
  now validate id format (`[A-Za-z0-9_-]{3,64}` — blocks `../`, `?fields=`,
  spaces; demo/test ids still pass) and **cross-tenant uniqueness** of
  `phoneNumberId` + `wabaId` (409, generic message, no owner leak), all
  **before any mutation** (token encryption included). Re-claiming own ids
  and clearing (`null`) still work. Residual: `waba_id` needs a DB unique
  index (migration, outside this lane) for the cross-process race;
  `phone_number_id` already has one.
- **BUG-2 env-token send-as-anyone**: `META_ACCESS_TOKEN` is now usable
  **only** when `project.phoneNumberId === META_PLATFORM_PHONE_NUMBER_ID`
  (and `wabaId === META_PLATFORM_WABA_ID` if set). Unbound env token =
  mock mode for everyone. Production boot guard refuses
  `META_ACCESS_TOKEN` without `META_PLATFORM_PHONE_NUMBER_ID`.
  ⚠️ Deploy check: if staging sets `META_ACCESS_TOKEN`, set the platform
  ids too or sends go mock (safe) / production boot fails (loud).
- **BUG-3 platform-admin self-register**: registration, invite-create,
  invite-accept and direct `POST /users` with a `PLATFORM_ADMIN_EMAILS`
  address are **403 reserved**. The owner account must be seeded
  out-of-band (internal `auth.register(..., {allowPlatformAdminEmail:true})`,
  used by demo seed); after that login is normal. Fail-closed by design:
  an unseeded admin email cannot be claimed via API at all.
- **BUG-13 agent reads**: agents now get 403 on `GET /billing`,
  `/billing/orders`, `/billing/alerts`, `/wallet`, `/users`,
  `/reports/summary`, `/jobs`, onboarding status/completeness (contains
  wallet balance). Dashboard for agents: `walletBalancePaise: null`,
  `billingAlerts: []`. Campaign list for agents has no cost fields.
- **BUG-5 JWT recheck**: every request reloads user+tenant; role/email
  come from the store (demotion/deletion effective immediately, deleted
  user = 401). Suspended tenant: mutations 402 `subscription_suspended`,
  reads + `/billing/*` + `/wallet/topup` stay open so the owner can pay
  to reactivate (no lock-out trap).
- **BUG-4 rate limits**: login buckets per-email (5/15m, as before),
  per-IP+email (5/15m), per-IP across accounts (30/15m, credential
  stuffing); dummy-hash verify for unknown emails (timing); maps capped.
  IP = socket, or first `X-Forwarded-For` only if `TRUST_PROXY=true`
  (set that on Render, else all users share the proxy IP bucket).
  Password-reset: new request invalidates earlier live tokens; confirm
  invalidates all others; max 5 requests/hour per IP+email
  (enumeration-safe `ok` response, nothing minted beyond cap).
- **BUG-14 wrong-typed auth fields**: login/refresh/logout/reset
  request+confirm/invite create+accept/`POST /users` → 400, never 500.
  Password length capped at 256 (scrypt CPU guard).
- **BUG-15 CSV formula**: reports CSV reuses contacts `csvEscape`
  (formula prefix + RFC4180). **BUG-16**: webhook verify token compared
  timing-safe (SHA-256 both sides). Graph id path segments
  `encodeURIComponent`-ed (upload-session id exempt: Meta-issued, contains
  `:` which Graph expects raw).
- **BUG-12**: `test/helpers.ts` no longer spreads `process.env`.

## 2. Meta rates, campaign truth, onboarding, reports

- **Rates** (`src/config.ts`): canonical **milli-paise** ex-GST —
  marketing 86,310 (86.31p), utility/auth/service 11,500 (11.5p).
  Wallet debit is whole-paise `round(milli/1000)` = **86p / 12p**, so
  preview totals always equal actual debits. Env overrides:
  `META_RATE_<CAT>_MILLI_PAISE` (preferred) or legacy `..._PAISE`.
  `META_RATES_VERIFIED` still **defaults false**; warnings reworded to
  "researched, NOT verified by Karuna". **GST 18% is exposed but NOT in
  the wallet debit yet** — Karuna must decide GST recovery before
  charging (wallet currently under-recovers GST by design, flagged in
  every warning string).
- **Free service allowance**: first 1,000 service replies/project/IST
  calendar month debit ₹0 (ledger entry written, so counting is durable
  and auditable; failed free dispatch refunds the slot). Config:
  `META_FREE_SERVICE_PER_MONTH`. `GET /wallet` adds
  `serviceAllowance {freePerMonth, usedThisMonth, remainingFree, month,
  timezone, nextServiceCostPaise}`. Reports expected service spend
  mirrors this (ranked per project-month, failed excluded).
- **Campaign draft truth**: create now stores real
  `recipientCount`/`costPaise` (was 0/0). Owner/admin list rows add live
  `previewRecipientCount, previewCostPaise, previewUnitCostPaise,
  previewExcludedOptedOut, walletBalancePaise, walletSufficient,
  metaRatesVerified` (draft/scheduled/paused; paused excludes
  already-queued/sent). Preview adds `unitCostMilliPaise,
  totalCostMilliPaise, gstRatePercent, ratesExcludingGst,
  totalCostWithGstPaise, metaRatesVerified, metaRatesWarning?,
  alreadyQueuedCount`.
- **Onboarding completeness**: `GET /projects/:id/onboarding/completeness`
  (owner/admin) and embedded as `completeness` in onboarding status:
  `{projectId, steps[{key,label,done,required,detail,nextAction}],
  requiredDone, requiredTotal, percentComplete, readyToSend, nextStep}`.
  Steps: project, business settings (services+location), Meta connected,
  ≥1 approved template, contacts, wallet funded (required); team invited,
  test message sent (optional).
- **Reports dates**: `from`/`to` already worked; now invalid date or
  `from>to` = 400. `byDay` gains `failed` and `outbound` excludes failed
  (daily rows now sum to the outbound total).
- Billing/wallet responses add `metaRatesMilliPaise, metaGstRatePercent,
  metaRatesExcludingGst` (billing: same names; wallet: same).

## 3. Contacts import + inbox

- **Dry-run**: `POST /contacts/import {projectId, csv, optInSource?,
  dryRun:true}` (or `?dryRun=1`) writes nothing and returns the exact
  plan. Report now: `{created, wouldCreate, skippedDuplicates, skipped
  (alias), errors[{row,value,reason}], contactIds, dryRun, totalRows}`.
  Real import is two-pass: whole batch quota-checked before first create
  (no partial import on quota failure).
- **Tag chips**: `GET /contacts/tags?projectId=` → `[{tag, count}]`.
- **Inbox server search/filter**: `GET /conversations?search=&status=&
  projectId=&assignedTo=me|unassigned|<email>&botPaused=true|false&
  unreadOnly=true&windowOpen=true|false&optedOut=true|false&limit=&offset=`
  — search matches name, waId, or **any message body** in the thread.
  Response stays a plain array. `GET /contacts` also accepts
  `limit`/`offset`.

## API changes the frontend lane must handle (exact)

1. Agent role: hide Billing/Wallet/Users/Reports/Jobs/Settings-connect
   surfaces — those GETs are now 403 for agents. Dashboard
   `walletBalancePaise` may be `null` (agent); `billingAlerts` may be `[]`.
2. Campaign list (owner/admin): use `previewRecipientCount` /
   `previewCostPaise` for draft/scheduled/paused rows + confirm modal;
   show `metaRatesWarning` from preview next to cost; cost is ex-GST,
   `totalCostWithGstPaise` available.
3. Contacts import: send `dryRun:true` first, show `wouldCreate`,
   `skippedDuplicates`, and `errors[]` rows; then real import.
   (`skipped` alias exists but prefer `skippedDuplicates`.)
4. Onboarding checklist: render `completeness.steps` from status or the
   completeness endpoint; `nextStep` is the first missing required action.
5. Inbox: pass `search/assignedTo/botPaused/unreadOnly/windowOpen/limit`
   to the server instead of client filtering.
6. Suspended tenants: mutations return 402 `subscription_suspended`;
   show banner + route to Billing (reads/billing still work).
7. Register/invite with a platform-admin email returns 403 with a
   "reserved" message — surface it as-is.
8. Wallet/billing: display milli-paise rates + "+18% GST extra, rates
   not yet verified" until Karuna flips `META_RATES_VERIFIED=true`;
   service allowance from `serviceAllowance`.

## Decisions / risks

- Whole-paise rounding (86p/12p) over fractional carry: preview == debit
  always; max <1p/message drift vs Meta ex-GST actuals, disclosed.
- GST not debited yet (commercial decision for Karuna, not code).
- Meta-id format allows `-`/`_` for demo ids; uniqueness is the real
  hijack defence. Proof-of-ownership still only via embedded signup /
  own token — a tenant can still *type* an unclaimed id, but without a
  token for it they stay mock and the real owner claiming later gets a
  409 to resolve via support (documented in the error message).
- Suspension blocks non-billing mutations (campaign draft creation
  included) — one existing test updated to the new semantics.
- Existing tests updated only where behaviour intentionally changed:
  rate expectations 15→12 / 80→86 / 160→172, live-context env-token
  platform binding, two agent test helpers with mismatched user id/key
  (latent bug exposed by JWT recheck), suspended campaign-create 402.
- Not done (out of lane/time): `waba_id` DB unique migration, durable
  webhook event ledger, Redis-backed rate limits, media upload limits,
  idempotency TTL. Login/reset limiters remain in-memory per instance.
