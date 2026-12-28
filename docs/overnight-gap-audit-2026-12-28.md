# Akspira WhatsApp — codebase gap audit (Wave 1) → Wave 2 backlog

Date: 2026-12-28 (overnight). Scope: read-only audit of `src/`, `web/src/App.tsx`,
`web/src/styles.css`, `web/src/api.ts`, `web/src/embedded-signup.ts`, `test/`.
Baseline taken as given: v0.5.0, 139 tests, staging live, UI audit done,
Venue basic + brick/marigold design kept (no redesign proposed anywhere below).
Guardrails for every recommendation: no Meta approval needed, no live sends,
no secrets, no registering Karuna's main number, mock-safe by default.

Effort: **S** = <2h, **M** = half day, **L** = >1 day. Risk = chance of breaking
existing behaviour / money / tenant isolation if done carelessly.

## 0. What is already strong (do not redo)

- Tenant isolation + role gates are systematic (`src/app.ts` route table,
  `ContactsService.getProject/getContact`, owner/admin gates on export,
  campaigns, billing, audit); cross-tenant = 404, tested in
  `test/team-a-backend.test.ts`, `test/team-c-authz-injection.test.ts`.
- Money safety: wallet debit/refund, campaign preview + wallet sufficiency
  (`CampaignsService.previewCampaign`), manual-payment approval only by
  platform admin (`BillingService.approveOrder`), placeholder Meta rates are
  loudly flagged (`billing.service.ts:462,483`, `reports.service.ts:103`).
- Idempotency-Key support server-side on send/campaign-create/retry
  (`src/app.ts` `idempotent()`), refresh-token rotation + reuse revocation
  (`AuthService.refresh`), login lockout, webhook signature + replay checks.
- UI basics after the UI audit: modal focus trap, skeletons, empty states,
  error banners with retry, aria labels, 44px targets, reduced-motion,
  mobile bottom nav, iOS-zoom-safe inputs (`App.tsx:35-131`, `styles.css`).
- Flow engine is genuinely generic/Tanglish-first with en/ta/tanglish packs,
  plan gates, hours/capacity checks (`flow.engine.ts`, `bookings.service.ts`).

The gaps below are therefore mostly **completeness, clarity and scale** gaps,
not missing foundations. Several backend capabilities exist but have no UI.

---

## 1. Feature map per section (current → gap)

### Dashboard (`App.tsx:398-455`, `GET /dashboard` app.ts:455)
Current: 7 tenant-wide count cards, billing alerts, 4-step getting-started
checklist (project → connect → contacts → inbox), package price line.
Gaps: counts are **tenant-wide, not selected-project** (checklist can show
"done" from another project); checklist ignores the steps that actually block
a first sale — business settings (services/location/hours), template-pack
approval state, wallet balance, test-the-flow, team invite; no today view
(bookings today, unread needing reply, failed), no trend vs yesterday/week;
cards are not clickable drill-downs; failed count capped at `limit:200`
(app.ts:466) so it can silently under-report.

### Inbox (`App.tsx:460-680`, `ContactsService.listConversations/enrichConversation`)
Current: open/closed/all, unread-only, client-side search (name/number/last
preview), 5s polling, assign, bot pause/resume, close/reopen, staff reply
(pauses bot), approved-template send with `|` params, 24h-window notice.
Gaps: **no saved/quick replies** (staff retype price/location/timing answers);
reply draft is one global state — switching conversation carries the draft
(and template params) to another customer, a wrong-send risk; search only
matches the **last message preview**, not history, despite the placeholder
promising "or message"; no filters for assigned-to-me / unassigned /
bot-paused / window-closed / opted-out / needs-human tag; single-line reply
input (no multiline, Enter always sends); no contact context panel (tags,
bookings, opt-in source); no media send UI though `/messages/media` exists;
polling refetches the full list + thread every 5s and
`enrichConversation` scans **all messages per conversation** (O(C×M)).

### Contacts (`App.tsx:682-740`, `contacts-csv.ts`, `contacts.service.ts`)
Current: CSV paste-import (Indian-mobile normalisation, dedupe, opt-in source
required, per-row errors returned by API), export (admin), client-side search,
read-only list.
Gaps: **import result is misreported** — UI reads `r.skipped`
(App.tsx:691-694) but API returns `skippedDuplicates`
(`CsvImportReport`, contacts-csv.ts:53), so owners see "skipped undefined";
per-row errors are counted but never shown (which rows/why); no dry-run
preview before committing an import; no file upload (paste only — hard on
phone); **no add-one-contact, edit name/tags, or opt-out/opt-in UI** though
`POST/PATCH /contacts`, `/opt-in`, `/opt-out` exist; no tag list/chips with
counts (campaign audience tag is free text — a typo = 0 recipients); search
is client-side over the full list although server `?search=&tag=` exists.

### Flows (`App.tsx:742-782`, `flow.engine.ts`, `POST /flows/simulate`)
Current: settings-driven generic flow (menu/price/location/booking/human/
STOP-START) in tanglish/en/ta; simulator page (non-production, admin only).
Gaps: simulator chats as `contacts[0]` — an arbitrary real contact — and
mutates it (records inbound, sets `lastInboundAt`, can book/opt-out); no
reset, no preset scenario buttons, bot buttons are not clickable in the log
(must type exact text), plain-text log; `GET /flows` + `Flow` type exist but
nothing creates/uses flow rows for new tenants (seed only) — dead surface;
no FAQ/keyword replies beyond price/location/book/human (e.g. "offer",
"parking", service-specific questions all fall to "Puriyala nga"); no
outside-hours auto-reply variant; flow state has no expiry (a customer
returning days later mid-booking resumes at a stale step).

### Bookings (`App.tsx:1270-1382`, `bookings.service.ts`)
Current: status filter, reschedule (modal, future/hours/capacity validated),
complete, cancel (confirm modal), reminder 2h-before + review 2h-after jobs
that self-neutralise on cancel/reschedule.
Gaps: **no manual booking create UI** though `POST /bookings` exists (phone/
walk-in bookings can't be entered); no today/upcoming grouping or search —
confirmed list is ascending from the oldest, so stale past-confirmed rows sit
on top; no customer phone shown; cancel/reschedule **do not notify the
customer** and the UI doesn't say so; no reminder-readiness indicator (if the
reminder template isn't Meta-approved the job silently sends nothing —
app.ts `sendBookingTemplate` returns early); times render in the browser's
timezone, not the project timezone (`fmtWhen` App.tsx:133); no no-show state.

### Templates (`App.tsx:784-845`, `campaigns.service.ts:createTemplate`, `template-pack.service.ts`)
Current: default pack provisioned pending per project, create, submit to
Meta, sync from Meta, status list.
Gaps: no **preview with sample values** (owner sees raw `{{1}}` body only);
create form has no param labels/language and almost no validation — server
checks only non-empty + category, so names with spaces/capitals, broken
`{{2}}`-without-`{{1}}` sequences and duplicates fail late at Meta submit;
**rejected templates are a dead end**: billing alert says "Edit and resubmit"
(billing.service.ts:457) but UI offers submit only for draft/pending and
there is no edit/clone; `rejectionReason` is not in the web `Template` type
or shown; pack is English-bodied ("Vanakkam {{1}}, your booking…") even when
project language is tanglish/ta; no per-template cost/category explanation
at create time.

### Campaigns (`App.tsx:847-962`, `campaigns.service.ts:92-230`)
Current: draft create, preview (recipients/excluded/unit+total cost/wallet/
sample renders), test-to-my-number, send/pause/resume/cancel with confirm
modal, recipient tracking + retry APIs.
Gaps: **draft list and send-confirm modal show `recipientCount`/`costPaise`
from the campaign row, which are 0 until send** (`createCampaign` sets 0/0) —
the confirm dialog literally says "go to 0 opted-in customers… estimated
₹0.00" unless the owner ran Preview first and remembers it; create silently
defaults to `projectTemplates[0]` if no template is chosen (App.tsx:876) —
wrong-template risk; empty params become `['']`; no param-count validation
against the template; audience tag free text (see Contacts); no schedule UI
though `scheduledAt` is supported; no recipient drill-down UI though
`GET /campaigns/:id/recipients` + retry exist; no results summary
(sent/failed/opt-outs) after send; placeholder-rate warning not shown next
to campaign cost.

### Products (`App.tsx:964-1013`, `catalogue.service.ts`, `catalog-sync.service.ts`)
Current: add product, list, sync/pull Meta catalogue, sync report summary.
Gaps: create-only UI — no edit price/name, deactivate, out-of-stock toggle
though `PATCH /products/:id` exists; no description/availability/image
fields; UI blocks ₹0 price (`Number(form.price) > 0`) although API and seed
allow free items (consultation); no catalogue-ID input though
`POST /projects/:id/catalog` exists — sync can fail with no in-UI fix;
per-product sync status only appears after a sync/pull in the same session.

### Reports (`App.tsx:1015-1095`, `reports.service.ts`)
Current: IST day buckets, message/booking/contact/wallet cards,
reconciliation difference, last-14-active-days, failed-message retry centre,
CSV export (admin).
Gaps: **no date-range UI** although API + CSV accept `from/to`
(`downloadReportCsv` in api.ts sends only timezone/project); no owner
summary in plain language ("this week: 42 chats, 9 bookings, ₹X Meta
charges, 2 opt-outs"); bookings are bucketed by `createdAt`, not
`appointmentAt`, so "bookings this week" mixes booking-made vs
appointment-due; contacts card is all-time while opt-outs are in-range
(ambiguous period); `byDay.outbound` includes failed messages while the
outbound total excludes them (reports.service.ts:52-58) — daily and total
disagree; no per-campaign or per-template breakdown; failed list capped
default 50 with no pagination.

### Billing (`App.tsx:1097-1229`, `billing.service.ts:467-489`, `GET /wallet`)
Current: plan/status/trial/period/quota cards, package buy buttons, wallet
top-up invoice, UPI reference modal, orders list, alerts, rate warning.
Gaps: **wallet balance and ledger are not on the Billing page** although
`GET /wallet` returns both — owner tops up blind (balance only on
Dashboard, summed across projects); top-up panel silently disappears when
no project is selected and never names which project it credits;
**"Submit later" is a dead end** — pending orders in the list have no
"submit reference" button, so the only path is creating a duplicate
invoice; no quota usage for templates/users/projects/campaigns (API returns
all); buy buttons have no busy guard (double-click = two invoices; server
idempotency exists but web never sends a key); no GST/invoice download,
no renewal reminder state beyond alerts.

### Audit (`App.tsx:1231-1268`, `audit.service.ts`)
Current: actor/action substring filter, latest 100, total count.
Gaps: agents see the nav item but API is owner/admin-only → error page
instead of hidden/explained; `GET /audit/facets` and `from/to/offset`
exist but UI has no dropdowns, date filter or pagination (older entries
unreachable); Clear button clears inputs but doesn't reload; action names
shown raw-ish (`humanStatus` only); detail strings can contain customer
numbers (PII) with no masking guidance.

### Settings / onboarding (`App.tsx:1384-1664`, `onboarding.service.ts`, `business-settings.service.ts`)
Current: team invites (token shown once, revoke), business settings form
(services/prices/hours/language/toggles/slot), embedded-signup connect with
PIN, status rows (quality/limit/catalogue), next-step hint.
Gaps: page order buries the two things a new owner needs (business settings,
connect) below Team; **onboarding completeness is Meta-only** —
`OnboardingService.status/nextStep` knows nothing about settings, contacts,
templates, wallet or a test message, so "complete" can still mean
unusable; no vertical presets (salon/clinic/boutique/repair) — new project
starts with empty services/location/greeting and Mon–Sat 10–20 defaults;
services are a `Name | Price` textarea (typos silently become ₹0, no
duration/description editing); register/subscribe retry endpoints exist but
have no UI buttons when onboarding stalls mid-way; manual Meta connect API
(`POST /projects/:id/meta`) has no UI (fine for clients, painful for
Karuna's own pilot setup); invite token has no copy button/link, and email
delivery depends on provider config the UI doesn't surface; quality/limit
never refresh after connect.

### Auth (`App.tsx:272-379`, `auth.service.ts`, `api.ts`)
Current: login/register/forgot/reset/invite-accept, refresh rotation,
lockout, dev reset token, localhost demo fill.
Gaps: register creates a tenant but **no project/preset**, so first screen
is an empty dashboard + checklist; no show-password, no strength hint
beyond 8 chars, no email-typo guard; invite/reset tokens travel in URL
hash and stay in browser history (not cleared after accept); access +
30-day refresh tokens in `localStorage` (XSS = full session; httpOnly
cookie is the real fix, L); no change-password / session list / 2FA;
`api()` discards HTTP status/code (message only), so UI regex-matches
"401|unauthor" to decide logout (App.tsx:172).

### Cross-cutting: performance, errors, accessibility, security
- **Bundle:** one 1,664-line `App.tsx`; all 12 pages + embedded-signup are
  in the initial bundle, no route lazy-loading (`vite.config.ts` has no
  splitting). Source ~142KB before React. Fine today, wasteful on slow
  mobile data — the exact client profile.
- **API client:** no timeout/AbortController, no GET retry/backoff, no
  typed errors, no Idempotency-Key on mutations (api.ts:54-67) despite
  server support → double-clicks can double-reply/double-invoice.
- **Pagination/search:** only audit + failed-messages are bounded.
  Conversations/contacts/messages/templates/campaigns/products/bookings
  return everything; dashboard counts by listing. First scale wall.
- **Accessibility:** good base (see §0). Remaining: list rows are `div`s
  (no list/table semantics), status conveyed partly by colour, `mini`
  buttons 40px, placeholder text `#937f70` on white is low-contrast,
  polling updates aren't announced (`aria-live` only in Flows log),
  no skip-to-content link.
- **Security:** web tier sends no CSP/frame/referrer headers
  (`web/nginx.conf` only cache headers; API sets its own). Tokens in
  localStorage (above). Otherwise strong: encrypted Meta tokens never
  echoed (`publicProject`), CSV formula-injection neutralised, logger
  redaction, production config guard (`config.ts:productionConfigProblems`).

---

## 2. Earlier-noted API gaps — verification

| Noted gap | Verdict | Evidence |
|---|---|---|
| Server search/pagination | **Confirmed missing** except contacts `search/tag` (unused by UI) and audit/failed limits | `listConversations` no search/limit; `listMessages`, `listTemplates`, `listCampaigns`, `listProducts`, bookings list unbounded |
| Wallet on Billing page | **Confirmed** — API exists, UI doesn't call it | `GET /wallet` app.ts:780; `BillingPage` never fetches it; `BillingView` type has no wallet |
| Reports dates | **API done, UI missing** | `reports.summary/exportCsv` accept from/to; `ReportsPage` + `downloadReportCsv` never send them |
| Onboarding completeness | **Confirmed partial** — Meta status only | `OnboardingService.status/nextStep`; dashboard checklist 4 steps, tenant-wide |
| Campaign draft cost | **Confirmed bug-grade** | `createCampaign` recipientCount/costPaise = 0; list + confirm modal display them |

## 3. Bugs / dead code / placeholder risks

| # | Item | Severity | Evidence |
|---|---|---|---|
| B1 | Contacts import shows "skipped undefined"; row errors hidden | Med (trust) | App.tsx:691 vs contacts-csv.ts:53 |
| B2 | Campaign confirm modal quotes 0 recipients / ₹0.00 for drafts | **High (money trust)** | campaigns.service.ts:104-105; App.tsx:954-958 |
| B3 | Campaign create defaults to first template if none chosen | Med | App.tsx:876 |
| B4 | Billing "submit later" → no way to submit reference on pending order | **High (revenue)** | App.tsx:1138-1141, orders list has no action; API `submitReference` fine |
| B5 | Inbox draft/template params carry across conversations | Med (wrong customer) | App.tsx:465,472 single state, `open()` doesn't clear |
| B6 | Reports byDay outbound includes failed; total excludes | Low | reports.service.ts:52-58 |
| B7 | Audit Clear doesn't reload; agents get error page | Low | App.tsx:1257; nav shows audit to all roles |
| B8 | Dashboard checklist/counts tenant-wide, not per project; failed capped 200 | Med | app.ts:455-467 |
| B9 | Simulator mutates arbitrary first contact (book/opt-out possible) | Med (staging data) | App.tsx:750; app.ts:662-676 |
| B10 | Dead/unused surface: `GET /flows` + Flow rows (seed only), `/jobs`, `/jobs/failed`, `/media/assets`, `/messages/{media,interactive,catalogue,send,template}`, contacts POST/PATCH/opt-in UI, bookings POST UI, products PATCH UI, campaign recipients UI, onboarding register/subscribe UI, catalogue-id UI, `/audit/facets`, `/wallet` UI, direct `POST /users` | Low each, high in aggregate (paid-for capability invisible) | app.ts route table vs App.tsx calls |
| B11 | Placeholder Meta rates flow into campaign preview/report costs; warning absent in Campaigns | Med until rates verified | config.ts:36,80-85; preview returns unitCostPaise with no verified flag |
| B12 | Seed demo is thin: 1 contact, no conversations/bookings/campaign/report history; confirmation template pending while reminder/review/offer approved | Med (selling) | seed.ts:7-68 |
| B13 | Legal pages still draft / support email placeholder | Med (Meta review) | app.ts TERMS_HTML "DRAFT… [OWNER TO CONFIRM]" |
| B14 | No TODO/FIXME debt found; mock modes are labelled honestly | — positive | grep TODO/FIXME = 0 in src/web |

---

## 4. Improvement catalogue (safe overnight, no Meta/live-send/secrets)

| # | Improvement | Evidence | Value for a Tamil local business | Effort | Risk | Test needed |
|---|---|---|---|---|---|---|
| I1 | Campaign truth pack: confirm modal + list use live preview numbers (fetch preview on Send click), require explicit template choice, validate param count, show placeholder-rate note | B2/B3/B11 | Owner never approves a ₹0/0-people send; cost confidence = willingness to run offers | S | Low | UI logic test/manual: draft confirm shows preview totals; no-template blocks create |
| I2 | Billing wallet panel: balance + last ledger entries for selected project, name the project on top-up, "submit reference" on pending orders, busy/idempotency on order create | B4, §Billing | "En wallet-la evlo irukku?" answered where they pay; fewer duplicate invoices/support calls | S–M | Low | API already tested; add view-shape test if billing view extended |
| I3 | Contacts import honesty: fix skipped count, show row errors (row no. + reason), dry-run preview endpoint (`?dryRun=1` reusing import logic), tag chips with counts | B1 | Owner fixing a 500-row list sees exactly which numbers are wrong instead of giving up | M | Low | csv tests: dry-run creates nothing, counts match real import |
| I4 | Contacts manage UI: add-one, edit name/tags, opt-out/opt-in (admin), tag filter chips feeding campaign audience select | B10 | Daily counter work without CSV; campaign audience picked, not typed | M | Low | Existing API tests cover endpoints; add opt-out role test if touched |
| I5 | Onboarding completeness: server checklist (project, settings services+location, template pack state, wallet > 0, contacts > 0, Meta connected, test flow done) + dashboard/settings UI with deep links; reorder Settings (connect + business first) | §Dashboard/Settings | New owner self-serves to "ready" without Karuna on a call | M | Low | Unit: checklist states for fresh vs configured project; tenant isolation |
| I6 | Vertical presets on project create (salon/clinic/boutique/repair/tuition): services+prices, hours, greeting, language — editable after | business-settings defaults empty | Demo in 1 minute with recognisable prices; less blank-page fear | M | Low | Preset applies only to new project; Starter plan gates intact |
| I7 | Inbox saved replies: Tanglish presets derived from settings (price list, location/timings, booking link text, review ask) + owner-saved snippets in localStorage v1; per-conversation drafts | §Inbox | Staff reply in 2 taps in the customer's language; no wrong-customer draft | S–M | Low | Manual: draft isolation; preset text reflects settings |
| I8 | Inbox filters: assigned-to-me/unassigned/bot-paused/window-closed/needs-human; honest search label or server message search | §Inbox | Morning triage: "yaar reply pannanum?" in one filter | S (client) / M (server) | Low | Filter logic on enriched fields |
| I9 | Reports owner pack: date presets (today/7d/30d/custom IST), plain-language summary line, CSV uses same range, fix byDay failed, bookings by appointment date (label clearly) | §Reports, B6 | Owner forwards one line to partner/accountant; numbers reconcile | M | Low–Med (semantics) | reports tests: range, IST edges, byDay=total, appointment bucketing |
| I10 | Template pack UX: WhatsApp-style preview with sample values, name/body validation (lowercase_underscore, sequential {{n}}, duplicate), param labels auto-derived, rejection reason + clone-to-edit | §Templates | Fewer Meta rejections; owner sees the actual customer message | M | Low | validation unit tests; clone keeps pending status |
| I11 | Rich demo seed + reset: conversations, bookings today/tomorrow, campaign sent, wallet ledger, failed message, reports history; demo-only reseed guard; simulator preset buttons + dedicated demo contact + reset flow state | B9/B12 | Karuna demos a living business, not an empty shell; safe to rehearse | M | Med (seed only, guard carefully) | seed idempotent; never runs when real tenants exist / in production |
| I12 | Bookings today view: Today/Tomorrow/Upcoming groups, phone + search, manual create form, reminder-readiness badge (template approved? wallet?), "customer not notified" copy on cancel/reschedule | §Bookings | Front desk runs the day from one screen; no silent reminder failures | M | Low | create via existing API tests; grouping by project tz |
| I13 | API client reliability: timeout, typed `ApiError{status,code}`, GET retry w/ backoff, Idempotency-Key per mutation intent, busy guards on reply/order/campaign buttons | api.ts:54-67 | Flaky mobile data stops double-sends/double-invoices | S–M | Low | unit: retry only GET/idempotent; 401 refresh still once |
| I14 | Server pagination + search: `limit/offset` (array-compatible) + `search` for conversations (name/number/message), contacts UI uses server search; cap messages with latest-N + before cursor | §cross-cutting | Inbox stays fast at 10k contacts; search finds old chats | M | Med (contract) | pagination/search tenant-scoped tests; old clients unaffected |
| I15 | Route lazy-loading + split embedded-signup; keep design identical | App.tsx single bundle | Faster first load on budget Android/4G | S | Low | build output chunks; all routes render |
| I16 | A11y pass: list semantics for rows, aria-live for inbox updates, 44px mini, placeholder contrast, skip link | styles.css | Older owners/staff, screen-reader users | S | Low | manual keyboard/axe spot check |
| I17 | Web security headers in nginx (CSP allowing FB SDK + API origin, frame, referrer, nosniff); clear invite/reset token from URL after use | web/nginx.conf; App.tsx:273 | Session/token hygiene without auth rewrite | S | Med (CSP can break FB SDK — test connect flow) | headers present; embedded signup still loads |
| I18 | Audit UI completion: hide for agents, facets dropdowns, date range, load-more, human action labels | §Audit | Owner answers "who changed this?" without support | S | Low | existing audit API tests |
| I19 | Products manage UI: edit/deactivate/stock toggle, description, ₹0 allowed, catalogue-ID field, persistent sync status | §Products | Price changes without re-adding; sync failures fixable in UI | S–M | Low | PATCH already tested |
| I20 | Campaign results + recipients UI: sent/failed/skipped counts, recipient list + retry button, schedule picker | B10 | Owner sees offer outcome, retries failures | M | Low | recipients/retry API tests exist |
| I21 | Flow FAQ keywords from settings (offer/parking/payment/UPI…) + flow-state expiry (e.g. 6h) + outside-hours reply | flow.engine.ts | Fewer "Puriyala" dead ends at night | M | Low | flow tests per keyword/expiry |
| I22 | Auth polish: show-password, project+preset creation right after register, clear token from hash | §Auth | Fewer failed first logins; instant demo-able workspace | S | Low | register flow manual |

Explicitly **not** overnight: httpOnly-cookie session rewrite (L, auth risk),
real payment gateway, Meta rate verification (owner decision), template
language variants submission (needs Meta), multi-instance store locking
(already documented in app.ts), any redesign.

---

## 5. Wave 2 — ranked top 10 implementation backlog

Order = value × safety for tomorrow's selling + first paying clients.
Items 1–4 are money/trust fixes; 5–8 make the product demoable/self-serve;
9–10 protect scale. Each is independently shippable and mock-safe.

1. **Campaign cost truth (I1)** — S. Preview-backed confirm, explicit
   template choice, param validation, rate-placeholder note.
   *Accept:* draft Send shows real recipients + ₹ total + wallet check;
   create without template is blocked; tests green.
2. **Billing wallet + reference resume (I2)** — S–M. Balance/ledger on
   Billing, project named on top-up, submit-reference on pending orders,
   double-submit guard. *Accept:* owner can finish a "submit later"
   invoice; balance matches `/wallet`.
3. **Contacts import honesty + tag chips (I3, chips from I4)** — M.
   Fix skipped count, row-error list, dry-run preview, tag counts.
   *Accept:* dry-run numbers = real import numbers; bad rows named.
4. **Onboarding completeness checklist (I5)** — M. Server checklist +
   dashboard/settings deep links, Settings reorder.
   *Accept:* fresh tenant sees exact next steps; configured project shows
   all-green except Meta while approval pending (honest, not blocking demo).
5. **Inbox saved replies + per-conversation drafts + triage filters
   (I7+I8 client-side)** — M. Tanglish presets from settings.
   *Accept:* 2-tap price/location reply; draft never crosses customers.
6. **Reports owner pack (I9)** — M. IST date presets, summary sentence,
   CSV range parity, byDay/bookings semantics fixed + labelled.
   *Accept:* 7-day view, CSV and cards agree; reconciliation still ₹0.
7. **Template preview + validation + rejected clone (I10)** — M.
   *Accept:* invalid name/params blocked with plain message; rejected
   template shows reason and can be cloned, edited, resubmitted (pending).
8. **Rich demo seed + simulator presets/reset (I11)** — M.
   *Accept:* fresh demo shows living inbox/bookings/reports; reseed is
   demo-guarded and production-impossible; simulator uses demo contact.
9. **Bookings today + manual create + reminder readiness (I12)** — M.
   *Accept:* today list correct in project tz; walk-in booking created;
   unapproved reminder template shows a visible warning, not silence.
10. **Reliability + scale slice (I13, then I14 conversations/contacts)**
    — M. Timeout/typed errors/idempotency keys/busy guards first;
    limit/offset + server search second, array-compatible.
    *Accept:* double-click reply/order creates one record; inbox search
    finds message text server-side; existing tests unchanged + new
    pagination tests.

Stretch if night remains: I15 lazy routes (S), I16 a11y (S), I18 audit UI
(S), I6 vertical presets (M, pairs with #4/#8), I19 products manage (S–M).

### Suggested overnight sequencing (parallel-safe by file)
- Lane A (web-only): #1, #2 UI, #5, #6 UI, #7 UI — mostly `App.tsx`/`api.ts`;
  serialise within the lane to avoid merge pain in the single file.
- Lane B (server): #3 dry-run, #4 checklist API, #6 semantics, #10
  pagination — `contacts-csv.ts`, `onboarding.service.ts`,
  `reports.service.ts`, `contacts.service.ts` + tests.
- Lane C (seed/flow): #8, #9 reminder-readiness data.
- Gate every lane on `npm test` + web `npm run build`; no live sends —
  verify campaign/billing paths in mock mode only.

## 6. Test plan for Wave 2
- Keep 139-test suite green; add focused tests named in §4 per item
  (csv dry-run, checklist states, reports range/semantics, template
  validation, pagination/search isolation, seed guard).
- Manual mock-mode pass: register → preset/checklist → import (bad rows) →
  simulator booking → campaign preview/confirm (₹ truth) → billing top-up
  submit-later → reports 7d + CSV. Screenshot desktop + 390px mobile;
  design must remain Venue-basic brick/marigold.
- Explicitly re-verify: tenant isolation on any new endpoint, agent role
  gates, placeholder-rate warnings still visible, no real WhatsApp send
  attempted in mock mode.
