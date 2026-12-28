# Wave3 QA lane — Akspira WhatsApp (2026-12-28 overnight)

Read-only QA except this report. No live sends, no staging writes, no secrets
read. Local API smoke ran on an ephemeral in-memory server (mock only, no
Meta token, clean env). Web build output went to `/tmp`, not `web/dist`.
Times UTC 2026-12-27 (= IST 2026-12-28 early morning). Other lanes were
editing during this run; timing/reruns are noted where they matter.

## Verdict

**PASS with 1 low security-adjacent bug + 2 low UX/deploy findings.**
Final state at 22:41 UTC: **166/166 tests, typecheck clean, web build clean,
backup smoke OK, load mock 0 errors, API smoke 79/80** (only failure =
catalogId duplicate claim, BUG-QA1). Staging API healthy; staging web is an
older build than local (deploy pending, BUG-QA3).

## 1. Tests / typecheck / build / backup / load (with rerun timing)

| Run (UTC) | Result |
|---|---|
| 22:32 `npm test` (v0.5.0 tree) | **153 pass / 0 fail** (28.9s) |
| 22:33 `npm run typecheck`, web `tsc --noEmit`, `vite build --outDir /tmp/...` | all exit 0; JS 120.62kB gzip 34.68 + react 140.87/45.26, CSS 24.65/6.02 |
| 22:33 `npm run backup:smoke` (clean env) | OK, checksum `03580e09…`, sparse seed counts |
| 22:33 `npm run load-test -- 500 20` | 0 errors, 682 rps, p50 25ms p95 38 p99 167 max 186 |
| 22:33 `npm run load-test -- 2000 50` | 0 errors, 619 rps, p50 70 p95 113 p99 567 max 701 |
| 22:36–22:37 `npm test` rerun | **136 pass / 17 fail** — Wave3 backend lane had just landed rich demo seed (`src/seed.ts` 22:35), migration `009_wave3_hardening.sql`, media magic-byte sniffing, app.ts +8k, but tests not yet updated. Failure groups: rich-seed counts (12: reports 5≠1, bookings 8≠1, inbox 5≠1 ×2, products/pg-sync/flow 6≠2, catalog 3≠2, campaign draft 3≠1, inbox search extra hit, hardening 5≠4), migration-009 expectations (2: 9≠8), media sniff vs 4-byte fake PNG in tests (3: upload 400≠201). No edits after 22:35 at that point, so this was a real mid-lane state, not a race in my run. |
| 22:38 typecheck + web build (v0.6.0) | exit 0; JS 128.19kB gzip 36.85, CSS 25.12/6.09 |
| 22:38 backup smoke | OK with rich seed: 2 projects, 7 contacts, 4 conversations, 8 messages, 11 templates, 7 bookings, 6 products, checksum `a9881f9f…` |
| 22:41 `npm test` rerun (after lane updated tests 22:38–22:40, +13 `wave3-backend` tests) | **166 pass / 0 fail**, exit 0 |
| 22:41 typecheck, web tsc+build, load 500/20 | exit 0; load 0 errors, 671 rps, p50 24 p95 63 p99 163 max 184 |

Load caveat: in-process mock (dashboard + flow simulate), no Postgres/Redis/
Meta — a regression smoke, not a capacity claim.

## 2. Local API smoke — fresh tenant, mock only (80 checks, 79 pass)

Ephemeral server, explicit minimal env (no `META_ACCESS_TOKEN`, no DB/Redis),
seeded demo only as platform admin. Flow, all verified by status + payload:

- `GET /health` `/ready` `/privacy` `/terms` 200; CORS allowlisted origin
  echoed, `https://evil.example` gets no ACAO (OPTIONS + GET).
- Register fresh tenant 201 → duplicate register 409 → wrong login 401 →
  `/me` owner, dashboard 0 projects.
- Create project 201 → PATCH settings (services/location) → onboarding
  status + completeness (steps/percent/nextStep shape) 200.
- Contacts import **dry-run**: CSV 5 rows (2 valid, 1 in-file dup, 1 invalid
  number, 1 missing opt-in source) → `wouldCreate=2, created=0,
  skippedDuplicates=1, errors=2, totalRows=5`, and contacts list still 0
  after. Real import → `created=2`, list 2 opted-in, tags `vip=2`.
- Template create with `status:'approved'` in body → still **pending**
  (no self-approve); list = 4 pack + 1 custom.
- Campaign draft → `recipientCount=2, costPaise=172` (draft truth);
  preview → unit 86p / 86310 milli, total 172p, `totalCostWithGstPaise=204`,
  `metaRatesVerified=false` + warning, `canSend=false` (pending template,
  wallet 0), list rows carry `previewRecipientCount/previewCostPaise`.
- Billing/wallet: wallet 0 with milli rates + `serviceAllowance`
  (1000 free); top-up order pending, balance still 0; self-approve 403;
  platform-admin approve → balance 100000p; Growth subscription order +
  admin approve; orders/alerts list; preview then `walletSufficient=true`,
  still `canSend=false` (pending template). No send attempted.
- Booking: Starter → 403 `plan_gate`, Starter toggle-enable → 403; after
  Growth upgrade booking still disabled until manual toggle (BUG-QA2);
  enable toggles → booking 201 confirmed, overlap 409, list/get OK.
- Reports summary 200, invalid `from` 400, export.csv `text/csv`.

## 3. Wave2 security regressions (all pass except BUG-QA1)

- **Duplicate phone claim**: tenant A claims `phoneNumberId=111222333444`,
  `wabaId=999888777666`; tenant B same phone → **409**, B's project still
  `phoneNumberId=null, wabaId=null` (validate-before-mutate); duplicate
  waba → 409; formats `../evil`, `123?fields=name`, `has space` → 400.
  Cross-tenant wallet → 404.
- **Env token**: `clientFor` foreign phone = null (mock), waba mismatch =
  null, platform phone+waba = live client constructed (no network call),
  unbound env token = null + `liveMode=false`; production guard flags
  `META_ACCESS_TOKEN` without `META_PLATFORM_PHONE_NUMBER_ID`.
- **Admin email**: self-register / invite / direct `POST /users` with the
  platform-admin email → **403** each; seeded admin login still works.
- **Agent billing 403**: agent GET `/billing`, `/billing/orders`,
  `/billing/alerts`, `/wallet`, `/users`, `/reports/summary`, `/jobs`,
  onboarding status+completeness → **403** each; dashboard
  `walletBalancePaise=null`, `billingAlerts=[]`; campaign list has no
  `previewCostPaise`; conversations still 200.

### BUG-QA1 (Low, security-adjacent): catalogId duplicate claim not blocked
Wave2 doc claims catalog-id set got format **and cross-tenant uniqueness**;
code only validates format (`src/app.ts:1098`
`project.catalogId = validateMetaId(...)`, no `assertMetaIdsAvailable`).
Repro (local mock): tenant A `POST /projects/:id/catalog
{catalogId:'777666555444'}` → 200; tenant B same body on its project →
**200** (expected 409), B's project now carries A's catalogId. Still true
on 22:41 rerun. Impact is limited — catalog sync/send still needs the
project's own Meta client/token, so this alone doesn't send as the victim —
but it's a claim-integrity/doc mismatch. Fix: extend
`assertMetaIdsAvailable` to `catalogId` (validate-before-mutate), or
correct the Wave2 doc.

### BUG-QA2 (Low, UX): Growth upgrade doesn't enable booking toggles
Project created on Starter gets `bookingEnabled/reminders/review=false`
(settings default = plan at creation). After paying/approving Growth,
`GET settings` shows `planAllowsBooking=true, bookingEnabled=false`;
`POST /bookings` → 403 `booking_disabled` until the owner manually flips
the Settings toggles. Onboarding completeness doesn't flag it. Paid
feature looks broken. Fix options: auto-enable on plan upgrade, or surface
"turn on booking" in completeness/dashboard checklist.

## 4. Staging (read-only GET/OPTIONS, 22:34 + 22:42 UTC)

API `https://akspira-whatsapp-api.onrender.com`:
- `/health` 200 `{"ok":true,"service":"akspira-whatsapp-ts","stage":4}`
  (~0.8–1.2s); `/ready` 200 postgres + redis/bullmq checks ok.
- `/privacy`, `/terms` 200 HTML — but still "DRAFT FOR OWNER REVIEW —
  last updated 2026-12-26" (older than local Wave3 legal pages).
- CORS: OPTIONS/GET with `Origin: https://akspira-whatsapp.pages.dev`
  echoes ACAO exactly; evil origin gets no ACAO. Security headers present
  (nosniff, frame DENY, no-referrer, no-store). Note: no `version` in
  staging health vs local Wave3 `stage/version` — staging API is pre-Wave3.

Web `https://akspira-whatsapp.pages.dev` (browser UA; python-urllib UA gets
Cloudflare 403 code 1010 — bot filtering, not an outage):
- `/`, `/privacy.html`, `/terms.html`, `/data-deletion.html` 200;
  `/favicon.svg` 200 `image/svg+xml` (831B).

### BUG-QA3 (Low, deploy): staging web stale; apple-touch-icon masked by SPA fallback
- Staging index loads `assets/index-7KpQ3Cb9.js` / `index-DRfbmt0m.css`
  (no react vendor chunk) vs local build `index-XKuOX42W.js` +
  `react-nf7bT_Uh.js` / `index-BqY_EGwY.css` — Wave2/3 frontend not deployed.
- `GET /apple-touch-icon.png` → **200 `text/html`** (SPA index fallback),
  not the 180×180 PNG that exists in `web/public` + local dist and is
  referenced by index/legal pages. `/favicon.ico` and any nonexistent path
  also return 200 index — fallback masks missing assets. Fix is the pending
  deploy; verify content-type after deploy, not just status.

## 5. UI harness screenshots + overflow audit

`screenshots-overnight/` = 20 PNGs (22:27–22:28 UTC): desktop 1440×1000 +
mobile 390×844 for **9 of 12 routes** (dashboard, inbox, contacts,
bookings, templates, campaigns, reports, billing, settings) +
`small320-campaigns` (320×700) + `wide1920-billing` (1920×1080).
Spot-checked visually (mobile dashboard/billing, small320 campaigns,
desktop campaigns): no horizontal overflow visible; bottom nav is a
scrollable strip (cut-off labels are the scroll affordance); 320px
placeholders/project name truncate acceptably. Desktop campaigns fixture
shows a sent campaign "100 recipients · ₹80.00" — stale harness data at the
old 80p rate, not current 86p pricing; draft row in that shot also predates
the 22:33–22:34 integration edits, so screenshots are **not evidence for
the current App.tsx**.

`screenshots-ui-audit/{before,after}/metrics.json` (22:09/22:11, pre-Wave2
frontend): after-fix `hOverflow=false`, `docSW == innerWidth` at all 14
viewports (320–1920 + auth + modal); before-fix mobile `docSW = iw+24`.
The 8–9 mobile "bad" buttons in after-metrics are bottom-nav buttons inside
the intentional `overflow-x:auto` fixed nav (`nav scrollW=1005,
clientW=320`), not page overflow. **Overflow claim is therefore only
proven for the 22:11 build** — re-run the harness on the final build
before claiming no-overflow for Wave3 UI.

**Screens/states not covered by overnight screenshots:**
- Routes: **flows, products, audit** (desktop + mobile) — only covered by
  older `docs/ui-polish-screenshots/` (18:36, pre-Wave2).
- Auth screen (login/register/forgot/invite tabs) at current build.
- Modals/flows: create project, campaign preview/confirm + test-send,
  contacts import dry-run preview/errors, template create/preview,
  billing top-up/submit-reference, manual booking + reschedule.
- Agent-role UI (hidden billing/reports/audit), suspended-tenant banner,
  empty/loading/error states, legal pages, onboarding-incomplete dashboard.

## 6. Not verified here

Real Meta send/webhook/embedded signup (mock only by design), staging
authenticated flows (read-only), Postgres/Redis load, migration 009 against
a real DB, post-deploy staging build. GST treatment + rate verification
remain Karuna decisions (`metaRatesVerified=false` correctly surfaced).
