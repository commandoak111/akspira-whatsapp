# Pilot client onboarding runbook — Karuna-facing

Plain steps, Tanglish-friendly. One pilot client first, learn, apram scale.
Pricing (fixed): **Starter ₹2,500 / Growth ₹4,999 / Premium ₹7,999 per
month + Meta per-message charges at actuals** (wallet top-up). Registration
always starts on Starter trial (14 days) — plan assign panradhu Karuna
(platform admin) mattum dhaan. Related: `billing-operations.md`,
`meta-app-review-checklist.md`, `smoke-test-and-rollback.md`.

## 0. Sell panna munnadi (before promising anything)
- [ ] Smoke A–G green on the stack client will use (`smoke-test-and-rollback.md`)
- [ ] Meta verification + client display name path clear (`meta-app-review-checklist.md`) — Meta time namma control la illa
- [ ] Karuna herself experienced the full flow on own number: signup → template → reply → booking → STOP
- [ ] Free stack na client kitta honest-aa sollanum: "first reply sometimes ~1 minute delay aagalam (server sleep)"; paid/hosted na andha caveat illa

## 1. Discovery call (30 min)
Kekka vendiyadhu:
- Business enna, daily WhatsApp enquiries evlo? Yaaru reply panra, evlo neram aagudhu?
- Booking/appointment business-aa? Reminder/repeat sales venuma? (plan decide panna)
- Ippo use panra number edhu — personal-aa, business-aa? WhatsApp Business app la already irukka?
- Customers kitta opt-in eppadi vaangirukeenga? (offer message anuppa idhu mukkiyam)
- Facebook account / Business Manager irukka? Illana create panna help panlam.

Plan guide: reply mattum → Starter. Booking+reminder+review → Growth.
Repeat sales/campaign → Premium. Doubt na Growth la start, upgrade eppovum panlam.

## 2. Commercial confirm (writing la — WhatsApp message podhum)
- Plan + monthly price, Meta charges actuals separate (wallet la top-up, per message debit)
- Setup enna included: number connect, display name, 2–3 templates, bot flow, staff training 1 session
- Client responsibilities: own number + OTP + two-step PIN avanga kitta dhaan; opted-in contacts mattum; template content avanga approval
- Trial/payment terms: eppadi pay pannanum (UPI/bank), invoice number varum (`AKSP-YYYY-NNNNN`), approval apram dhaan plan active
- Exit: data export (contacts CSV) eppovum kedaikkum, number avangadhu dhaan — lock-in illa nu clear-aa sollanum

## 3. Setup day (Karuna + client, ~1–2 hrs, screen-share or in person)
1. Client Akspira account register panna sollanum (Starter trial auto)
2. Embedded signup: client **avanga Facebook login** la WABA + number connect panranga. Password/PIN Karuna kekka koodadhu, paakka koodadhu.
3. OTP client phone ku varum, avanga dhaan enter pannanum
4. Display name submit (real business name) — approval Meta time, client ku munnaadiye sollanum
5. Business settings: timings, services, booking slots, welcome message (Tanglish la client tone la)
6. Templates: booking confirmation + reminder (utility), oru offer template (marketing, opt-in irundha mattum) — submit, approval wait
7. Wallet top-up first amount (Meta charges ku), Karuna admin approve pannanum
8. Test: Karuna number la irundhu "hi" → reply, booking full flow, STOP → silence, START → back. Client paakka test pannanum.

## 4. Training (1 session, staff included)
- Inbox: reply eppadi, human takeover eppo, bot eppo silent aagum
- Contacts: add/import, opt-in source mark panradhu, STOP honour panradhu
- Campaign: preview paathu, audience check panni, apram dhaan send; daily limit/quality rating enna
- Billing page: balance, low-balance alert, top-up order eppadi
- Problem na: Karuna WhatsApp number ku message; enna details anuppanum (time, customer number, screenshot)

## 5. First week support
- Day 1: evening check — replies correct-aa, booking varudhaa
- Day 3: template quality, failed messages (`/messages/failed`) check
- Day 7: numbers review client oda — enquiries, bookings, response time; next plan fit discuss
- Daily (Karuna): Render/Neon/Upstash usage if free stack; `/ready` check

## 6. Promise panna koodadhu (do NOT promise)
- ❌ "Meta approval indha date la varum" — Meta decides; range mattum sollanum
- ❌ "Unlimited bulk message day one" — new number limit + quality rating irukku; spam na number restrict aagum
- ❌ "Sales guarantee / ivlo revenue varum" — tool reply speed + follow-up improve pannum, result business oda offer/service la irukku
- ❌ "24x7 zero downtime" free stack la; "Meta charges free" — actuals separate, rates change aagalam
- ❌ Client customers ku opt-in illama marketing — policy violation, number risk
- ❌ Password/PIN share panna sollradhu; client number ah Karuna account la vechirukradhu

## 7. Promise panna vendiyadhu (DO promise — and keep)
- ✅ Number + data client odadhu, export eppovum
- ✅ STOP sonna udane stop; opt-in contacts mattum
- ✅ Setup + training + first-week check-ins included
- ✅ Meta charges transparent: wallet ledger la per-message theriyum
- ✅ Problem na same-day response (working hours), honest status — theriyadha vishayatha theriyadhu nu sollanum

## 8. Pilot success criteria (2–4 weeks)
- Bot replies working, booking/reminder flow live, staff confident
- At least one real booking/enquiry handled end-to-end
- Client renews / pays first month without chasing
- Karuna notes: setup time, support questions, enna automate panna mudiyum — next client onboarding faster aaganum
