# Pilot Launch Checklist — Karuna Actions (28 Dec 2026)

One page, in deadline order. Tick only what you have actually seen working —
"submit panniten" is not "approve aagiduchu". No client promise, outreach or
live send is authorised by this checklist; it is preparation until every
gate in §7 is green. Related: `meta-app-review-checklist.md`,
`meta-webhook-setup.md`, `pilot-client-onboarding.md`, `opt-in-capture-kit.md`,
`template-pack-tamil.md`, `owner-outcome-report.md`, `demo-tenant-script.md`.

## 1. 🔴 Deadline: INR billing — by Thursday 31 Dec 2026

Research (28 Dec 2026): India sold-to businesses must move WhatsApp accounts
to **INR billing by 31 Dec 2026**; from 1 Jan 2027 Meta stops delivering
messages from non-INR accounts of eligible businesses. Verify in Meta's own
dashboard — research is the alarm, Meta is the proof.

- [ ] Open Meta Business Settings → WhatsApp accounts / billing for the
      Akspira portfolio: billing currency = **INR**? Screenshot/note the
      status + date for your records (no secrets in the note)
- [ ] If not INR: start the migration now, before feature work; note what
      Meta asks (payment method, tax/GST details) and the deadline shown
- [ ] Check the same for any client WABA you will manage — pilot client
      billing currency confirmed before their first send
- [ ] Confirm researched rates in Meta dashboard (marketing ₹0.8631,
      utility/service ₹0.115, +18% GST, first 1,000 service/month/number
      free) — only then set rates + `META_RATES_VERIFIED=true`; until then
      every client quote says "Meta actuals, verify panni solluven"

## 2. Meta app — icon, privacy, category, webhook

Known state: app **Akspira Connect** + Embedded Signup config exist, allowed
domain saved; Business Verification + App Review in review; icon/privacy
URL/category were missing. Re-check current status first — don't redo done work.

- [ ] Business Verification status checked in Business Settings → Security
      Centre; any Meta query answered inside their window; 2FA on all admins
- [ ] App icon uploaded (`assets/meta-app-icon-1024.png` is in the repo —
      use the final approved icon, not a placeholder)
- [ ] Privacy policy + terms URLs live on public HTTPS, no login wall, no
      "DRAFT / [OWNER TO CONFIRM]" text; support email filled + monitored;
      data-deletion path works. (Staging API legal pages were flagged stale
      in QA — confirm the URLs Meta has point at the current pages)
- [ ] App category + business/support email filled in App settings
- [ ] Webhook: callback `https://akspira-whatsapp-api.onrender.com/webhook`,
      verify token matches Render `WEBHOOK_VERIFY_TOKEN`, fields subscribed:
      `messages`, `message_template_status_update`,
      `phone_number_quality_update`, `account_update`
      (steps: `meta-webhook-setup.md`; wake Render `/health` first)
- [ ] Embedded Signup config id + app id/secret in Render env only (never
      chat/git/docs); allowed domains include the Pages origin
- [ ] App Review: advanced access only for permissions actually used,
      screencast of the real flow, working reviewer login/instructions

## 3. AiSensy track (separate — don't mix with own platform)

- [ ] AiSensy KYC status checked (submitted 26 Dec 2026): approved?
      Display name approved? What exactly is pending, in their words?
- [ ] Retest end-to-end on AiSensy after approval (virtual-number trial
      stopped after 5 messages earlier — confirm real delivery now)
- [ ] Decide: first pilot on AiSensy for speed, or wait for own-platform
      approval? Weigh chatbot add-on cost, ~26% message markup, client
      lock-in on their WABA setup vs waiting. Write the decision + date here:
      **Decision: ______________________**
- [ ] Rule either way: never sell a flow Karuna hasn't experienced working
      herself, on the exact track the client will use

## 4. Fresh SIM + number strategy

- [ ] **Main number +91 91235 40915 stays on the WhatsApp Business app —
      never register it for the API.** No exceptions for "just testing"
- [ ] Buy/activate one fresh SIM in Karuna/Akspira name for own-platform
      live testing (OTP-capable, stays recharged); two-step PIN set + kept
      by Karuna, not in any doc/chat
- [ ] Per-client default = fresh SIM in **client's** name; migration of an
      existing shop number only with written owner consent after the
      app-history warning (`opt-in-capture-kit.md` §8)
- [ ] Virtual-number option priced + ownership/exit verified before it is
      ever quoted to a client

## 5. GST + pricing decisions (Karuna decides, then price card prints it)

- [ ] Packages ₹2,500 / ₹4,999 / ₹7,999: **GST-inclusive or +GST?** Write it
      on every quote. (Competitors mostly quote +GST; inclusive can be a
      selling point only if margin math still works)
- [ ] Is Akspira GST-registered for client invoicing? If yes: GSTIN on
      invoice, wallet top-up GST treatment, Meta-charge pass-through wording.
      If no: what invoice/receipt does the pilot client get? Take accountant
      advice — this checklist is not tax advice
- [ ] Wallet: minimum top-up, low-balance threshold, refund of unused
      balance on exit — written before first top-up is taken
- [ ] Premium content decision: will Karuna personally run one managed
      campaign/month per Premium client (copy, list clean, send, report)?
      If not, redefine Premium or sell Growth + per-campaign fee — set that
      fee now: **₹________ / campaign**
- [ ] Annual discount? (Wati/DoubleTick discount 27–33% annual.) Decide or
      explicitly defer — don't improvise it on a sales call
- [ ] Setup fee? Included setup scope is in `pilot-client-onboarding.md`;
      if setup is free, say what "free" covers and what it doesn't

## 6. Product gates before a paying pilot

- [ ] Wave-2/3 overnight fixes verified: campaign preview shows real
      recipients/cost (never ₹0), saved replies, owner report range,
      security highs from `overnight-qa-audit-2026-12-28.md` fixed +
      regression-tested; full suite green; staging `/health` + `/ready` ok
- [ ] Live smoke on the real test number: inbound → bot reply → booking →
      confirmation/reminder template → STOP → silence → START; webhook
      statuses land; wallet debits match Meta actuals
- [ ] Template pack submitted + approved in expected categories
      (`template-pack-tamil.md`); review request budgeted as marketing
- [ ] Opt-in kit printed/tested for the pilot business (QR, counter stand,
      staff script, consent record) — `opt-in-capture-kit.md` §9
- [ ] Free-stack honesty ready if pilot runs on free staging: first-reply
      sleep delay (~30–60s) told to the client before payment, or paid
      hosting in place

## 7. Pilot criteria — pick the first client against this, not hope

**Go only when all true:** Meta verification + display name + template
approvals in hand for the chosen track · INR billing confirmed · rates
verified · live smoke passed on a real number · Karuna has experienced the
full flow herself · GST/pricing decisions in §5 written down.

**Pilot client fit:**
- [ ] One business, Growth-shaped pain (booking + reminder + review:
      dental/salon/clinic) or enquiry-heavy retail; owner reachable,
      staff will use the inbox
- [ ] Opted-in customer base exists or counter-QR capture starts day one;
      owner agrees in writing: no blast to old/unconsented lists
- [ ] Fresh SIM in client's name ready; OTP/PIN with client; display name
      matches real business; documents (GST/Udyam etc.) available if Meta asks
- [ ] Owner agrees to coupon/source tally (`owner-outcome-report.md` §4) —
      without it, renewal proof won't exist
- [ ] Commercials in writing: plan, GST treatment, Meta actuals separate,
      setup scope, exit = number + contacts export with client, no sales
      guarantee, no Meta-approval-date guarantee

**Pilot success (2–4 weeks, from `pilot-client-onboarding.md`):** bot +
booking/reminder live, ≥1 real booking/enquiry end-to-end, staff confident,
first month paid without chasing, owner report delivered with attributed
numbers, Karuna's setup/support time logged for client #2 pricing.

**Stop/pause triggers:** quality rating drops, blocks spike, template
paused, wallet/billing mismatch, owner demands unconsented blast — pause
sending, fix cause, tell the owner plainly same day.
