# Akspira WhatsApp — Competitor & Meta Policy Research (Overnight Wave 1)

**Date / access date for all web sources: 28 December 2026 (IST).**
**Scope:** Public web only (`browser.search`/`browser.open`); no signups, no live sends.
**Context:** Karuna's Tamil local-business agency (Chennai / Chengalpattu / Cuddalore /
Villupuram), packages Starter ₹2,500 / Growth ₹4,999 / Premium ₹7,999 per month,
Meta message charges separate. Own platform v0.5.0 on free staging, mock mode,
Meta Business Verification + App Review pending.
**Our capabilities baseline:** `README.md`, `docs/demo-tenant-script.md`,
`docs/qa-security-load-2026-12-28.md` in this repo (read 2026-12-28).

> **Evidence honesty:** Competitor pricing pages are geo-priced and JS-heavy, so most
> figures below come from multiple independent December-2026 write-ups that each claim
> to have read the vendor's own pricing page/rate card on a stated date. Where 3+
> sources agree on the same figure, treat it as **verified-enough for positioning**,
> not as a quote. Anything labelled **[Inference]** is my judgement, not a sourced fact.
> GST treatment is the biggest inconsistency across vendors — flagged per vendor.
> Re-check the live vendor page before quoting a client a competitor's price.

---

## 1. Executive summary — the five things that matter

1. **Akspira is not the cheapest software, and cannot be sold as software.**
   DIY entry plans: AiSensy Basic ₹1,500/mo, Interakt Growth ₹2,799/mo +GST,
   Wati Growth ₹2,999/mo, Gallabox Basic ₹2,999/mo (quarterly). Our Starter ₹2,500
   (reply-only, no booking) and Growth ₹4,999 sit **above** all of them. The only
   defensible pitch is **done-for-you**: Tamil/Tanglish setup, templates written and
   approved, booking/reminder/review running, staff trained, owner report — i.e.
   the client buys bookings and saved receptionist time, not a login. **[Inference,
   strongly supported by pricing table in §3]**
2. **Meta's India per-message rates (INR card, effective 1 Oct 2026): marketing
   ₹0.8631, utility/authentication/service ₹0.115, +18% GST.** First 1,000 service
   replies/month/number free. Our config placeholders (marketing 80p, utility/auth
   15p, service 0p in `src/config.ts`) are **wrong in both directions** and must be
   corrected + `META_RATES_VERIFIED=true` before any client wallet is billed.
3. **Two October-2026 Meta changes break old assumptions:** (a) service replies are
   no longer unlimited-free — charged after 1,000/month/number; (b) utility templates
   sent inside an open 24h window are charged again. Any "replies are free" sales
   line is now false. Also: **INR billing migration deadline 31 Dec 2026** for
   India sold-to businesses (3 days from this report) — confirm our Meta account
   billing currency immediately.
4. **Every competitor charges a markup on Meta messages (roughly +10–26%) except
   Zoko (Meta paid direct + per-conversation fee).** "Meta actuals, no markup,
   shown on your bill" is a real, simple differentiator for Akspira — keep it.
5. **Competitors sell breadth (AI agents, Instagram inbox, Shopify, calling, CRM
   integrations). We should not chase breadth.** For dental/salon/fitness/boutique/
   retail in Tamil Nadu, the sale is: *enquiry answered in Tanglish at 11 pm →
   appointment booked → reminder cuts no-show → review request → owner sees numbers.*
   Our current build already covers most of that chain in mock mode; the gaps are
   mostly **live-Meta, trust and attribution**, not features (see §7).

---

## 2. Meta WhatsApp Business Platform — pricing & policy (2025–26)

### 2.1 Pricing model change: conversation → per-message

- **Verified fact:** Since **1 July 2025** Meta charges **per delivered message**,
  not per 24-hour conversation. Only business-sent, delivered messages are charged;
  customer messages are free. Each message has one category = one charge.
  Sources: https://vatli.co/guides/whatsapp-api-pricing-india ,
  https://www.reachlee.co/guides/whatsapp-pricing/ (read Meta docs 16 Dec 2026),
  https://nexeor.app/guides/whatsapp-business-api-cost-india (checked 23 Dec 2026).
- **Verified fact (India INR rate card, effective 1 Oct 2026, before GST):**

  | Category | Use | ₹/delivered msg | With 18% GST |
  |---|---|---:|---:|
  | Marketing | offers, launches, re-engagement, festive greetings | 0.8631 | 1.0185 |
  | Utility | order/booking/payment updates, appointment reminders | 0.1150 | 0.1357 |
  | Authentication | OTP / login codes | 0.1150 | 0.1357 |
  | Service | free-form replies inside 24h window | 0.1150 after first 1,000/mo/number free | 0.1357 |
  | Authentication-international | OTP to Indian numbers from eligible non-India businesses | 2.4971 | — |

  Sources: https://codly.in/blog/whatsapp-business-api-pricing-in-india ,
  https://mindmark.in/whatsapp-business-api-pricing-india/ ,
  https://www.arautomation.agency/whatsapp-business-api-pricing-india ,
  https://lakecipher.com/guides/whatsapp-business-api-pricing-india/ (read 24 Dec 2026).
  Multiple sources say Meta's 1 Jan 2027 INR card leaves India rates unchanged;
  Meta revises rates only on quarter starts (1 Jan/1 Apr/1 Jul/1 Oct) with ≥1 month
  notice. **Stale-data warning:** any blog quoting "₹0.78 marketing / free service
  conversations / per-conversation pricing" is pre-July-2025 or pre-Oct-2026 — do
  not use it in client material.
- **Verified fact:** From **1 Oct 2026**, service replies charged after the free
  1,000/month/number (unused don't roll over), and utility templates inside an open
  window are charged from the first one (they were free Jul 2025–Sep 2026).
  Sources: https://smstake.com/blog/whatsapp-business-api-pricing-guide-2026.html ,
  https://lampstone.co/blog/whatsapp-api-pricing-india/ (checked 12 Dec 2026).
- **Verified fact:** India sold-to businesses must move WhatsApp accounts to **INR
  billing by 31 Dec 2026**; from 1 Jan 2027 Meta stops delivering messages from
  non-INR accounts of eligible businesses.
  Source: https://www.duramatertechnologies.com/blog/whatsapp-crm-price-in-india ,
  corroborated by https://nexeor.app/guides/whatsapp-business-api-cost-india .
  **Action for us:** check Akspira's own Meta portfolio billing currency this week —
  this is a hard deadline, not a pricing nicety.
- **Free entry point (Click-to-WhatsApp ads):** Customer taps a Facebook/Instagram
  CTWA ad, messages from the WhatsApp phone app, business replies within 24h →
  marketing/utility/auth/service messages free for a window. **Conflicting sources
  on duration:** older guides say 72 hours; December-2026 sources citing Meta's
  28 Sep 2026 changelog say **up to 7 days**. Treat 72h as safe in client promises,
  7 days as ceiling. Ad spend itself is auction-priced, paid separately.
  Sources: https://leapstream.in/blog/click-to-whatsapp-ads (read 21 Dec 2026),
  https://botcadence.com/blogs/click-to-whatsapp-ads-free-messaging-window ,
  https://www.buyernexus.ai/en/click-to-whatsapp-ads-72-hour-free-window (72h version).

### 2.2 The 24-hour window, templates, categories

- **Verified fact:** A customer message opens a **24-hour customer service window**;
  inside it the business can send free-form messages (text/media/interactive).
  Outside it, **only pre-approved templates** can be sent. Templates are reviewed
  (automated + manual), decision usually within 24h; only `APPROVED` templates can
  send; edits re-enter review; rejected templates can be edited/appealed with a sample.
  Sources: https://talksorted.com/blog/whatsapp-opt-in-template-approval-rules
  (Meta docs checked 7 Nov 2026), https://beecmo.com/blog/whatsapp-marketing-compliance-india .
- **Verified fact:** Every template is categorised **marketing / utility /
  authentication**. Meta can re-categorise a template it judges miscategorised
  (e.g. a "utility" template with promotional copy becomes marketing — at 7.5× the
  price). **[Inference for us:]** our default pack needs care: `appointment_confirmation`
  and `appointment_reminder` are utility; `festive_offer` is marketing; `review_request`
  is very likely marketing in Meta's eyes (it promotes the business), so budget it at
  ₹0.8631, not ₹0.115, until Meta approves it in a category.
- **Template quality:** Meta rates templates GREEN/YELLOW/RED from user reactions
  (blocks/reports); low-quality templates can be paused/disabled.
  Source: https://beecmo.com/blog/whatsapp-marketing-compliance-india .

### 2.3 Opt-in, quality rating, messaging limits

- **Verified fact:** Businesses must get **opt-in before messaging**: clearly state
  the person is opting in, name the business, comply with applicable law. Method is
  the business's choice (website form, SMS, IVR, in-person/paper). Separate opt-ins
  per category are allowed. Give clear opt-out instructions and honour them
  (our STOP handling already does this). Weak opt-in → blocks → low quality →
  rate-limiting. Sources: https://talksorted.com/blog/whatsapp-opt-in-template-approval-rules ,
  https://repzo.com/guides/whatsapp-marketing-campaigns .
  **[Inference:]** For Tamil local businesses the practical opt-in assets are a
  counter QR code ("scan to book on WhatsApp"), a `wa.me` link on Google profile/
  Instagram, and a consent line on the billing/booking form. We currently store
  opt-in source on CSV import — good — but have no QR/link generator or consent-proof
  record per contact (see gaps).
- **Messaging limits (tiers):** Limit = unique people you can message outside a
  service window in rolling 24h, set **per business portfolio** (shared across
  numbers). Tiers reported as 250 → 2,000 → 10,000 → 100,000 → unlimited; reaching
  2,000 needs business verification **or** 2,000 delivered high-quality messages in
  30 days; automatic scale-up when quality is high and ≥half the limit used in 7 days.
  **Conflicting/stale sources** still list old 1,000/10,000/100,000 tiers — do not
  quote those. Sources: https://beecmo.com/blog/whatsapp-marketing-compliance-india ,
  https://repzo.com/guides/whatsapp-marketing-campaigns .
  **[Inference:]** A single dental/salon will live happily at 250–2,000/day; tier is
  not a pilot blocker, but a festival broadcast to 5,000 old contacts on day one
  would hit limits and quality risk — pace first campaigns.
- **Per-user marketing cap:** Meta also caps marketing messages one person receives
  across businesses (error 131049 when hit) — another reason broadcasts to stale
  lists under-deliver. Source: https://beecmo.com/blog/whatsapp-marketing-compliance-india .
- **AI chatbot rule (flag, secondary source):** WhatsApp's updated Business Solution
  Terms bar **general-purpose** AI chatbots on the Platform (reported effective
  15 Jan 2026 for new users); task-specific business bots (booking, support, sales
  for that business) remain the intended use. Source:
  https://beecmo.com/blog/whatsapp-marketing-compliance-india . **[Inference:]** Keep
  any future Akspira AI strictly business-task-scoped (prices, booking, FAQs of that
  shop) — which is also what sells. Verify against Meta terms before building AI.

### 2.4 Onboarding / KYC reality (what every BSP makes the client do)

- **Verified fact:** To go live a business needs: Meta Business portfolio, a phone
  number that can receive SMS/voice OTP and is **not active on the WhatsApp/
  WhatsApp Business app** (or a new/virtual number), an approved **display name**
  (matches brand/website, normal capitalisation, no generic names/emoji/ALL CAPS),
  and — to scale past low limits and unlock features — **business verification**
  with documents proving legal name + address/phone. In India commonly: GST
  certificate (easiest, name+address together), Udyam/MSME certificate, certificate
  of incorporation, shop & establishment licence, business bank statement; PAN alone
  often insufficient (no address). GST is **not compulsory** — Udyam (free) works for
  proprietors. Name/address typed must match the document exactly; a working HTTPS
  website showing the business helps. Meta decision reported from ~10 minutes to
  14 working days. Tamil-language documents may need stamped English translation
  (Meta's supported list includes English/Hindi/Bengali, not Tamil).
  Sources: https://www.vartaapi.com/guides/meta-business-verification-documents-india/
  (Meta docs read 12 Dec 2026), https://fastsend.in/guides/whatsapp-business-api-requirements
  (updated 20 Nov 2026), https://www.straightup.co.in/blog/whatsapp-business-api-approval ,
  https://superlane.io/guides/meta-verification-gst .
- **[Inference — big local-business friction:]** Many Chennai/Tamil Nadu small shops
  run WhatsApp Business app on their personal/shop number and have no website and
  possibly no GST/Udyam. Migrating that number to the API means losing the app
  experience they know. The done-for-you onboarding (documents, Udyam help, display
  name, template approval, staff training in Tamil) **is** the product Akspira can
  charge for — competitors mostly self-serve this and churn on it.

---

## 3. Competitor pricing (India, as listed Dec 2026)

All plan prices ₹/month. "Monthly" = billed monthly unless stated. Message rates =
per delivered message to Indian numbers, on top of plan, from prepaid wallet/credits
unless stated. GST: **flagged per vendor; where sources disagree, assume +18% extra.**

| Vendor | Entry plan | Mid plan | Top self-serve | Chatbot/AI | Marketing msg | Utility msg |
|---|---|---|---|---|---:|---:|
| **AiSensy** | Free Forever ₹0; Basic ₹1,500 | Pro ₹3,200 | Premium ₹9,100; Unlimited ₹45,000 | Chatbot Flows **+₹2,500** add-on; AI Agent +₹1,350 (1,000 AI msgs) | ₹1.09 | ₹0.145 |
| **Wati** | Growth ₹2,999 (₹2,199 annual) | Pro ₹6,499 (₹4,899 annual) | Business ₹18,499 (₹14,799 annual) | AI agent included (credits by plan) | ₹1.0357 Growth / ₹0.9926 Pro / ₹0.9667 Business | ₹0.1495 / ₹0.1495 / ₹0.1380 |
| **Interakt** (Jio Haptik) | Growth ₹2,799 **+GST** (WhatsApp Starter ₹3,499/qtr, one channel; ₹999/mo Starter is Instagram-only) | Advanced ₹3,799 +GST | Enterprise custom | Linear flows in Growth; branching in Advanced; AI add-on ~₹2,499–3,000 (sources conflict) | ₹0.958 Growth / ₹0.949 Advanced | ₹0.150 / ₹0.140 |
| **DoubleTick** | Starter ₹4,500 monthly (₹3,500 qtr / ₹3,000 annual) **+GST** | Pro ₹6,200 monthly +GST (₹4,200 annual) | Pro+AI ₹11,200 monthly +GST (₹7,700 annual); Enterprise custom | No AI on Starter; AI only in Pro+AI bundle | ₹0.99 | ₹0.1294 |
| **Gallabox** | Basic ₹2,999 qtr-billed (₹2,399 annual) +GST | Essential ₹6,999 (₹5,599 annual) | Advanced ₹16,999 (₹13,599 annual) | AI credits in plan; WhatsApp AI agent from Essential | ₹0.9926 | ₹0.1323 |
| **Zoko** (Shopify-first, USD) | Starter $49.99 (~₹4,200–4,800) | Plus $79.99 | Elite $139.99; Max $499.99 (Shopify listing) | Prebuilt Shopify flows; custom flow $5.99/mo each | Meta rate paid direct to Meta + Zoko per-conversation fee ($0.015 Starter) | same |
| **Akspira (ours)** | Starter ₹2,500 reply-only | Growth ₹4,999 booking/reminder/review | Premium ₹7,999 repeat sales | Tanglish booking flow included (Growth+) | Meta actual ₹0.8631 +GST, no markup (positioning) | Meta actual ₹0.115 +GST |

Sources (accessed 2026-12-28):
- AiSensy: https://responseify.in/compare/aisensy-pricing (verified 25 Dec 2026),
  https://www.reachlee.co/guides/aisensy-pricing/ (read 16 Dec 2026),
  https://www.skalix.ai/blog/aisensy-pricing-india (page as of 24 Dec 2026),
  https://wabb.in/blogs/wabb-vs-aisensy (checked 1 Dec 2026). Note: AiSensy message
  rates ₹1.09/₹0.145 = ~26% over Meta list — highest markup in this set. GST on
  plans unclear in sources (one says +GST, others silent) — **conflicting, verify**.
- Wati: https://mantisai.in/resources/wati-pricing (checked Dec 2026),
  https://getzappio.com/wati-pricing (20 Nov 2026),
  https://www.insidedm.io/blog/wati-pricing (17 Nov 2026). 7-day trial, no setup
  fee; extra user ₹1,299 (Pro) / ₹2,199 (Business); extra number ₹2,499/mo
  (Business only). GST not stated on page — assume extra.
- Interakt: https://www.skalix.ai/blog/interakt-pricing-india (24 Dec 2026),
  https://www.reachlee.co/guides/interakt-pricing/ (16 Dec 2026),
  https://productgrowth.in/tools/engagement/interakt/ (30 Nov 2026).
  **Stale-price trap:** many older pages quote Interakt ₹999/mo for WhatsApp —
  that plan is Instagram-only on monthly billing. AI add-on price conflicts
  (₹2,499 vs ₹3,000) across sources — verify before quoting.
- DoubleTick: https://responseify.in/compare/doubletick-pricing (verified
  26 Dec 2026), https://wabot.shop/doubletick-pricing/ (12 Dec 2026),
  https://www.insidedm.io/blog/doubletick-pricing (11 Nov 2026). Auth message
  rate conflicts (₹0.1294 vs ₹0.35 in one rate sheet) — irrelevant for our
  verticals (no OTP use case), flagged for completeness.
- Gallabox: https://responseify.in/compare/gallabox-pricing (verified 26 Dec 2026),
  https://conecxt.com/resources/gallabox-pricing-and-alternatives/ (11 Oct 2026),
  https://www.insidedm.io/blog/gallabox-pricing (11 Nov 2026). Quarterly/annual
  billing only (FAQ contradicts page on monthly — **conflicting**).
- Zoko: https://wabot.shop/zoko-pricing/ (12 Dec 2026),
  http://sitebot.in/blog/zoko-review/ (1 Dec 2026),
  https://richautomate.in/blog/zoko-pricing-india-2026 (Nov 2026). USD billing +
  forex + GST self-assessment makes it poor fit for Tamil local shops. **[Inference]**

**Markup summary [verified from tables above]:** vs Meta list (₹0.8631/₹0.115),
competitor marketing markups ≈ Interakt +10–11%, Wati +12–20%, DoubleTick/Gallabox
+15%, AiSensy +26%. Utility markups are proportionally larger (+13% to +39%).
At local-business volumes this is tens-to-hundreds of rupees/month — small money,
but "no markup, Meta actuals" is an easy trust line. The plan fee is where the
real difference sits.

---

## 4. Competitor features & differentiators

| Capability | AiSensy | Wati | Interakt | DoubleTick | Gallabox | Zoko |
|---|---|---|---|---|---|---|
| Shared team inbox | ✓ Basic+ (owner+5 agents) | ✓ (3–5 users, extra paid) | ✓ unlimited agents | ✓ (5–10 agents) | ✓ (3–10 users, hard caps low end) | ✓ |
| Broadcasts/campaigns | ✓ Basic+; scheduler+click tracking Pro+ | ✓ 15k/mo Growth, unlimited Pro+; scheduling Pro+ | ✓ Growth+ | ✓ Starter+ | ✓ (10k contacts/mo Basic) | ✓ |
| Chatbot flows | **Paid add-on ₹2,500** (5 bots, drag-drop) | Included (2 chatbots Growth) + AI agent | Linear Growth / branching+API Advanced | Bot Studio Pro+; ordering bot Pro | 5 flows Basic / 20 Essential / 100 Advanced | Shopify-triggered flows; custom flows paid |
| AI agent | Add-on ₹1,350/1,000 msgs | Included credits (2k–20k by plan) | Add-on ~₹2.5–3k | Only Pro+AI bundle | Credits in plan; WA AI from Essential | Paid AI add-ons |
| Templates | ✓ creation; TTL Premium | ✓ | ✓ | ✓ + analytics | ✓ | ✓ |
| Catalogue / commerce | Shopify/Woo Basic+; cart in chatbot add-on | Commerce integrations (2 Growth) | Catalogue + WhatsApp Pay Growth+ | Catalogues Starter+; Shopify Pro | Catalogue+payments Basic+ | **Core strength**: Shopify catalogue sync, cart/COD flows |
| Booking / reminders | Via chatbot flows (generic) | Via automation triggers (generic) | Via flows (generic) | Ordering bot; no vertical booking | Appointment booking only Advanced (₹16,999) | No (commerce) |
| CRM / pipeline | Tags/segments/attributes (limits by plan) | CRM integrations (HubSpot Pro, Salesforce Business) | Sales CRM separate ₹2,499/mo, 5 agents | Custom fields, CRM add-ons | Lead pipeline Advanced; Zoho/HubSpot Essential | Segments; Shopify data |
| Reports | Downloadable only Premium | Campaign analytics; click tracking Pro+ | Basic; advanced via add-ons | Reports Pro+ | Ads attribution Essential+ | Analytics all plans |
| Team controls | Access control Pro+; number masking Premium | Roles/masking Business | Unlimited agents, roles by plan | Roles Pro+ | Custom roles Advanced | Agent fees by plan |
| Other channels | CTWA ads manager all plans | Instagram/Messenger/TikTok/RCS/web/calling one inbox | Instagram included Growth+; RCS Enterprise | WhatsApp-first; calling add-on | Instagram + web widget all plans; AI voice Advanced | WhatsApp + web widget |
| Onboarding | Self-serve; virtual number ₹2,000/yr+GST; Turbo onboarding Premium | 7-day trial, self-serve | Self-serve, no setup fee | Demo-led sales | Onboarding support Essential+ | Shopify install, 7-day trial |

Sources: same pricing write-ups as §3 (feature rows read from vendor pricing/compare
pages Dec 2026), plus https://setsmart.io/blog/aisensy-pricing (25 Dec 2026) and
https://scalesaathi.in/reviews/interakt-review/ (30 Oct 2026).

**Differentiators in one line each:**
- **AiSensy:** cheapest headline + free plan + CTWA ads manager; chatbot/AI are
  add-ons, highest message markup. Marketing-broadcast positioning.
- **Wati:** most complete SMB suite (multi-channel inbox, AI included, integrations);
  price climbs fast with users/numbers; message markup on every plan.
- **Interakt:** India/D2C value — unlimited agents, Instagram bundled, catalogue +
  WhatsApp Pay at ₹2,799+GST; branching flows/AI cost more; Jio Haptik backing.
- **DoubleTick:** sales-team inbox + mobile app reputation, demo-led; expensive
  monthly, AI bundled only at ₹11,200/mo; many add-ons unpriced.
- **Gallabox:** lead-gen/inside-sales (AI agents, ads attribution, pipeline);
  booking only on ₹16,999 Advanced; quarterly lock-in.
- **Zoko:** Shopify only, USD — not a Tamil local-services competitor. **[Inference]**

**[Inference — the opening:]** None of them sells a *vertical outcome* for a dental
clinic/salon/boutique in Tamil: prebuilt Tanglish booking flow, reminder/review
templates written and approved, counter QR opt-in, staff training, owner outcome
report. Gallabox charging ₹16,999/mo before appointment booking appears is the
clearest proof that "booking done-for-you at ₹4,999" has room — **if** it is sold
as a managed result, not a dashboard login. Conversely, any client who compares
feature checklists will pick Interakt/Wati; don't fight on checklist.

---

## 5. Where Akspira stands today (from repo docs, mock mode)

**Already built & tested (139/139 tests, v0.5.0):** multi-tenant auth/roles,
contacts + tags + opt-in/out + CSV import/export, shared inbox (assign, close/
reopen, human reply pauses bot, `human` keyword handoff, 24h-window status,
template send from inbox), generic configurable booking flow (menu → price list →
book → confirm; services/prices/hours/slot capacity; double-booking and
outside-hours rejection; en/ta/tanglish strings), plan gate (Starter reply-only),
bookings CRUD/reschedule/cancel, reminder T-2h + review T+2h jobs, template pack
(confirmation/reminder/review/festive, pending until Meta approves) + template
sync/submit/status webhook, campaigns (tag audience, preview with cost, test-send,
pause/resume/cancel, per-recipient status/cost, opt-out recheck), products +
catalogue payload + Meta catalog sync (fake-tested), media/interactive messages,
wallet ledger + low-balance alerts, billing/subscription/manual UPI approval,
reports (messages by category/day IST, wallet reconciliation, bookings, opt-outs,
CSV export), quality/messaging-limit alerts from webhooks, audit log, embedded
signup UI + onboarding backend (untested live), security hardening (HMAC webhooks,
rate limits, idempotency, redacted logs).

**Not live / not built (per README "Remaining gaps"):** Meta verification/app
review/display name; live Postgres/Redis/Meta smoke on staging; verified Meta
rates in config; real payment provider + GST invoicing; WhatsApp Flows; live
catalog/media verification; email delivery for password reset/invites; production
hosting/domain. Demo is mock-mode with a Tanglish dental+boutique script — honest
demo, no real sends.

**[Inference] Feature-parity verdict:** Against competitor checklists we already
match the SMB core (inbox, flows, campaigns, templates, catalogue, reports, team)
and **exceed** them on vertical booking/reminder/review + Tanglish. We trail on:
AI agent, Instagram/multi-channel inbox, Shopify/Woo integrations, CTWA ads
manager/attribution, click tracking, CRM pipeline, calling, drag-drop flow
builder, mobile app. Of those, only CTWA attribution + click/conversion tracking
directly affect local-business sales (see gaps). The rest is breadth we should
mostly refuse.

---

## 6. Pricing positioning & worked examples

### 6.1 Positioning rules **[Inference]**

1. **Never sell Starter ₹2,500 as "reply-only software"** — AiSensy Basic ₹1,500
   includes broadcasts + inbox, Interakt ₹2,799+GST includes flows + catalogue.
   Starter only makes sense as *"we set up your WhatsApp number, menu, price list
   and inbox; you reply"* with setup/training included — or drop/reprice it.
   Consider making Growth the hero and Starter a setup-included entry.
2. **Growth ₹4,999 = "booking system done-for-you"**: Tanglish bot + booking +
   reminder + review + templates approved + staff training + monthly owner report.
   Compare against Gallabox Advanced ₹16,999 (booking tier) and DoubleTick Pro+AI
   ₹11,200, not against AiSensy Basic. One extra dental booking/month (cleaning
   ₹999–root canal ₹4,500 in our own demo seed) or 2–3 saved no-shows pays for it —
   use the client's own ticket size in the pitch.
3. **Premium ₹7,999 must include managed campaigns** (festive offer written,
   audience cleaned, sent, reported) — as DIY software it loses to Wati Pro
   ₹6,499 and Interakt Advanced ₹3,799+GST. If Karuna won't run campaigns monthly,
   Premium has no honest content yet; sell Growth + per-campaign fee instead.
4. **Keep "Meta actuals, no markup"** and show the rate card (₹0.8631/₹0.115+GST).
   Competitors' markups are small money but the transparency line wins trust with
   owners who fear hidden charges. State GST treatment of our own packages
   explicitly (currently unstated — fix in client material).
5. **Annual/quarterly discount:** competitors discount 5–33% for commitment
   (Wati annual −27%, DoubleTick annual −33% vs monthly). **[Inference]** Offer
   e.g. quarterly = setup free, annual = 2 months free, only after pilot proof;
   monthly-first reduces Tamil SMB hesitation vs Gallabox/DoubleTick lock-ins.

### 6.2 Worked example A — dental clinic, Growth (our hero case)

Assumptions/month: 500 marketing (review requests + one offer to opted-in patients),
600 utility (confirmations + reminders), service replies within free 1,000.
Meta actuals: 500×₹0.8631 + 600×₹0.115 = ₹500.55, +18% GST = **₹590.65**.
**Akspira Growth total ≈ ₹4,999 + ₹591 = ₹5,590/mo** (package GST treatment TBD).

Same message volume on competitors (plan + their message rates, as listed;
GST excluded where vendor doesn't state it — so competitor totals are flattered):

| Option | Plan+add-ons | Messages | Total/mo | Booking/reminder/review included? |
|---|---:|---:|---:|---|
| AiSensy Basic + Chatbot Flows | ₹4,000 | ₹632 | ₹4,632 | Generic flows, DIY setup |
| Wati Growth | ₹2,999 | ₹608 | ₹3,607 | Generic automation, DIY |
| Interakt Growth (+GST on plan) | ₹3,303 | ₹569 | ₹3,872 | Linear flows, DIY |
| Gallabox Basic (qtr, +GST) | ₹3,539 | ₹576 | ₹4,115 | No — booking on Advanced ₹16,999 |
| DoubleTick Starter (monthly, +GST) | ₹5,310 | ₹573 | ₹5,883 | No AI/bot studio on Starter |
| **Akspira Growth** | **₹4,999** | **₹591 (Meta actuals+GST)** | **₹5,590** | **Yes — Tanglish, done-for-you** |

Reading: we are ~₹1,700–2,000/mo above DIY Wati/Interakt. That premium must be
visibly bought back: setup, templates, training, Tamil support, monthly report,
and no owner time spent configuring flows. If the client is tech-comfortable and
price-led, we lose — qualify out early. **[Inference]**

### 6.3 Worked example B — boutique, Premium (repeat sales)

Assumptions/month: 2,000 marketing (new stock/festive to opted-in customers),
300 utility (order updates), 1,500 service replies (500 billable after free 1,000).
Meta actuals: 2,000×0.8631 + 300×0.115 + 500×0.115 = ₹1,818.20, +GST = **₹2,145.48**.
**Akspira Premium total ≈ ₹7,999 + ₹2,145 = ₹10,144/mo.**
At ₹1,499 average saree ticket, Premium needs ~7 extra orders/month vs doing
nothing — plausible only if campaigns are actually run and tracked with coupon/
reply codes. Without attribution, renewal will fail. **[Inference]**

### 6.4 Worked example C — salon, Starter

300 marketing + 200 utility: Meta ₹281.93 +GST = ₹332.68.
**Total ≈ ₹2,500 + ₹333 = ₹2,833/mo** — but Starter has no booking/reminder,
which is the salon's main pain (no-shows). **[Inference]** Push salons to Growth;
Starter fits only enquiry-heavy retail that truly just needs inbox+price list.

---

## 7. Ranked gap list (sales/result-focused, Tamil local businesses)

### 7.1 Must-have before pilot (no paying pilot without these)

1. **Meta live gate:** Business Verification + App Review + display-name approval
   for Akspira (Tech Provider path) and a tested embedded-signup onboarding on a
   real number; live smoke of send/receive/template/webhook on staging Postgres/
   Redis. Until then every demo stays mock — already the honest script.
2. **INR billing + verified rates:** Confirm Meta account on INR billing before
   31 Dec 2026 deadline; set config rates marketing 86.31p / utility 11.5p /
   auth 11.5p / service 11.5p, implement **1,000 free service messages/month/
   number** counting in wallet logic (currently service default 0p = we absorb
   cost silently), `META_RATES_VERIFIED=true`. Decide GST on packages + wallet
   top-ups and print it on the price card.
3. **Template pack approved in correct categories** (confirmation/reminder =
   utility; review/festive = expect marketing) in English + Tamil/Tanglish
   variants, with opt-out line on marketing templates. Pre-approve 2–3 variants
   per vertical (dental/salon/fitness/boutique/retail) so onboarding is days,
   not weeks of rejection loops.
4. **Opt-in capture kit:** counter QR + `wa.me` link generator with prefilled
   Tanglish text ("Vanakkam, appointment book pannanum"), Google-profile/Instagram
   link instructions, consent source+timestamp stored per contact, and a
   one-page Tamil opt-in SOP for staff. Without opt-in, campaigns = quality-rating
   suicide. Also a **number-migration warning script** (API number leaves the
   WhatsApp Business app) + virtual-number option pricing.
5. **Owner/staff alerts:** instant notification (WhatsApp to owner number, or
   email/push) on new booking, `human` handoff, failed reminder, low wallet,
   quality-rating drop. A bot that books at 11 pm but nobody sees it until morning
   loses the sale and the renewal. (Alerts API exists; delivery channel doesn't.)
6. **Booking reality pack:** staff/doctor/chair resource selection, holiday/
   leave calendar, customer self-cancel/reschedule via keyword/buttons, no-show
   follow-up template + rebook flow, waitlist for full slots. Dental/salon/
   fitness owners will test exactly these in week one.
7. **Payment link (manual-first):** send UPI/payment link for advance/deposit
   (salon/fitness/dental consultation) and mark paid manually; full gateway/
   in-chat Payments API later. Advance payment is the strongest no-show killer
   after reminders. **[Inference]**
8. **Attribution basics:** campaign coupon/reply codes, click tracking on links
   in templates, booking source field (bot/campaign/CTWA/walk-in), and a monthly
   owner report: enquiries → bookings → completed → no-shows → reviews → campaign
   orders. This report is the renewal document; current reports are operational,
   not outcome-based.
9. **CTWA referral capture:** store webhook `referral` data, show ad-source in
   inbox, respect free-entry-point window in wallet logic (don't debit Meta-free
   messages). Even if Karuna doesn't run ads yet, clients arriving from Instagram
   ads must not be mis-billed.
10. **Pilot commercial pack:** GST invoice process (manual UPI approval exists),
    refund/cancellation terms, data export on exit (contacts/bookings CSV —
    partly exists), support hours/SLA in Tamil, DPDP-aware privacy notice +
    consent wording. Trust paperwork closes local owners more than features.

### 7.2 Nice-to-have (after 3–5 paying pilots, pull by demand)

- **WhatsApp Flows booking form** (native date/slot picker) — better UX than
  text menus; competitors charge add-on/Advanced for Flows. Build one vertical
  flow (appointment) only.
- **In-chat UPI Payments API** via Razorpay/PayU (order_details + pay button) for
  boutique/retail; needs gateway + Meta payments onboarding per client.
- **Task-scoped Tamil AI FAQ** (prices, timings, location, services from settings;
  hard handoff to human; never general-purpose — see AI rule §2.3). Competitors
  charge ₹1,350–5,000/mo for AI; bundle carefully, watch per-message cost.
- **Drip follow-ups:** enquiry-no-booking nudge (24h/3d), lapsed-customer win-back
  (fitness/salon 30/45d), post-treatment care + review sequence. This is Premium's
  real content — build as prebuilt vertical journeys, not a generic builder.
- **Catalogue cart → order enquiry → payment link** for boutique/retail;
  stock/price CSV sync. (Catalogue send exists; cart/order state doesn't.)
- **Instagram DM inbox** (boutique/salon enquiries start there) — only if pilots
  demand it; Interakt/Gallabox bundle it, so it will come up in comparisons.
- **Google review tracking** (link clicks, review count snapshot) to prove the
  review-request ROI line in the owner report.
- **Multi-branch/multi-number** and staff-wise booking calendars for chains.
- **Mobile-friendly owner PWA/notifications** instead of a native app.

### 7.3 Do-not-build (explicit refusals)

- **Drag-drop flow builder / generic chatbot studio** — AiSensy/Wati/DoubleTick
  already own this; vertical prebuilt flows are our edge and far cheaper to support.
- **General-purpose AI chatbot** — policy risk (§2.3) and no local-business ROI.
- **Shopify/WooCommerce deep integrations, Salesforce/HubSpot CRM, RCS/SMS,
  WhatsApp calling/voice AI** — D2C/enterprise breadth; zero pull from dental/
  salon/boutique pilots.
- **Broadcast scale/speed race** (250–1,000 msgs/sec tiers) — local lists are
  hundreds–low thousands; quality and opt-in matter, throughput doesn't.
- **Own BSP-grade infra** (multi-region, 99.99% SLA marketing) before revenue;
  staging-grade reliability + honest support hours beat fake enterprise claims.
- **OTP/authentication product** — no use case in target verticals; auth pricing
  anomalies (DoubleTick ₹0.35) show it's a different business.

---

## 8. Risks & open questions for Karuna

1. **INR billing deadline 31 Dec 2026** — is the Akspira Meta portfolio already on
   INR billing? If not, this jumps the queue ahead of all feature work.
2. **GST stance:** Are ₹2,500/₹4,999/₹7,999 inclusive or +GST? Competitors mostly
   quote +GST; a GST-inclusive local price could be a selling point, but margin
   math must be explicit. Also: is Akspira GST-registered for invoicing clients?
3. **Premium content:** Will Karuna personally run monthly campaigns (copy, list
   cleaning, send, report) for Premium clients? If not, reprice/redefine Premium
   before selling it (see §6.1.3).
4. **AiSensy agency path vs own platform:** AiSensy Free Forever/Basic could
   onboard a first pilot *now* while Meta verification for our own platform is
   pending — but chatbot add-on +26% message markup + client lock-in on their
   WABA setup must be weighed. Decision needed: pilot on AiSensy for speed, or
   wait for own-platform approval? (No live sends authorised in this research.)
5. **Number strategy per client:** migrate shop number (lose Business app),
   new SIM, or virtual number (~₹2,000/yr via AiSensy as reference)? Owners will
   resist losing their app number — prepare the Tamil explanation + demo.
6. **Template category surprise:** if `review_request` approves as marketing,
   Growth message cost rises; price card should show review requests at marketing
   rate from day one to avoid a trust hit later.

---

## 9. Source list (all accessed 2026-12-28)

Meta pricing/policy (secondary sources citing Meta docs/rate cards, Dec 2026):
https://vatli.co/guides/whatsapp-api-pricing-india ·
https://www.reachlee.co/guides/whatsapp-pricing/ ·
https://nexeor.app/guides/whatsapp-business-api-cost-india ·
https://codly.in/blog/whatsapp-business-api-pricing-in-india ·
https://mindmark.in/whatsapp-business-api-pricing-india/ ·
https://www.arautomation.agency/whatsapp-business-api-pricing-india ·
https://lakecipher.com/guides/whatsapp-business-api-pricing-india/ ·
https://smstake.com/blog/whatsapp-business-api-pricing-guide-2026.html ·
https://lampstone.co/blog/whatsapp-api-pricing-india/ ·
https://www.duramatertechnologies.com/blog/whatsapp-crm-price-in-india ·
https://leapstream.in/blog/click-to-whatsapp-ads ·
https://botcadence.com/blogs/click-to-whatsapp-ads-free-messaging-window ·
https://talksorted.com/blog/whatsapp-opt-in-template-approval-rules ·
https://beecmo.com/blog/whatsapp-marketing-compliance-india ·
https://repzo.com/guides/whatsapp-marketing-campaigns ·
https://www.vartaapi.com/guides/meta-business-verification-documents-india/ ·
https://fastsend.in/guides/whatsapp-business-api-requirements ·
https://www.straightup.co.in/blog/whatsapp-business-api-approval ·
https://www.algonsolutions.com/blogs/whatsapp-commerce-upi-payments-automation

Competitors:
https://responseify.in/compare/aisensy-pricing ·
https://www.reachlee.co/guides/aisensy-pricing/ ·
https://www.skalix.ai/blog/aisensy-pricing-india ·
https://wabb.in/blogs/wabb-vs-aisensy ·
https://mantisai.in/resources/wati-pricing ·
https://getzappio.com/wati-pricing ·
https://www.insidedm.io/blog/wati-pricing ·
https://www.skalix.ai/blog/interakt-pricing-india ·
https://www.reachlee.co/guides/interakt-pricing/ ·
https://productgrowth.in/tools/engagement/interakt/ ·
https://responseify.in/compare/doubletick-pricing ·
https://wabot.shop/doubletick-pricing/ ·
https://www.insidedm.io/blog/doubletick-pricing ·
https://responseify.in/compare/gallabox-pricing ·
https://conecxt.com/resources/gallabox-pricing-and-alternatives/ ·
https://www.insidedm.io/blog/gallabox-pricing ·
https://wabot.shop/zoko-pricing/ ·
http://sitebot.in/blog/zoko-review/

Internal: `README.md`, `docs/demo-tenant-script.md`,
`docs/qa-security-load-2026-12-28.md`, `src/config.ts` (placeholder rates).

*No code was edited. No signups, no live sends, no client contact.*
