# Demo Tenant Script — Dental + Boutique + Salon Pack (Mock Mode, 10 Minutes)

A repeatable 10-minute client demo on staging
(web: https://akspira-whatsapp.pages.dev · API:
https://akspira-whatsapp-api.onrender.com), plus the one-time setup behind it.
Everything here is **mock mode**: no real WhatsApp messages are sent until
Meta Business Verification + App Review are approved and a real number is
connected. Say that out loud in every demo (honesty line below).
Companion packs: `opt-in-capture-kit.md`, `template-pack-tamil.md`,
`owner-outcome-report.md`, `pilot-launch-checklist-2026-12-28.md`.

**Positioning in one line:** Akspira is not cheaper software — it is
done-for-you. "Neenga login panni set panna thevai illa; naan unga business-ku
ready panni, staff-ku train panni, maasam oru report tharen." If the owner
wants DIY and has staff/time for it, say plainly that cheaper DIY exists
(objection table §4). That honesty closes the right clients.

## Read this first — staging realities

1. **Render sleeps.** Free tier sleeps after ~15 min idle; first page load /
   login can take ~30–60s. Wake it before the client arrives (checklist).
2. **Booking is plan-gated.** A fresh registration lands on Starter trial;
   the booking flow needs Growth/Premium (`planAllowsBooking`). Either the
   platform admin assigns Growth to the demo tenant beforehand (Billing admin
   assign), or demo booking from the locally seeded demo (below). On Starter
   the flow politely says booking isn't available — know which state your
   demo tenant is in before the call.
3. **The flow simulator is non-production only.** Flows page → "booking
   simulator" calls `POST /flows/simulate`, disabled when
   `NODE_ENV=production`. If staging runs production mode, the simulator
   errors. Test it during setup; if it's off, run the demo from a local
   instance (`npm run dev` + web dev, seeded demo tenant) or screen-share a
   pre-recorded run. Never promise the simulator live until you've clicked
   it yourself that day.
4. **Wave-2 surfaces — verify before you show.** Saved replies, the owner
   report view and campaign preview truth (recipients/excluded/cost/wallet)
   were overnight Wave-2 work. Click each one yourself that morning. If a
   surface is missing or shows ₹0/0 recipients on a draft, do **not** show
   it live — use the worked example in `owner-outcome-report.md` /
   `template-pack-tamil.md` and say "preview-la send panna munnadiye evlo
   peru, evlo cost nu theriyum" without clicking send. Never click Send on
   a campaign in a demo.

## One-time setup (do once, reuse every demo)

### A. Demo tenant + projects

1. Register a dedicated demo tenant on staging (e.g. business name
   "Akspira Demo", a demo email you control — **not** a client email, never
   reuse a real client's login). Keep the password in your password manager,
   not in this doc.
2. Platform admin: assign **Growth** plan to the demo tenant so booking works.
3. Create two projects (one project = one business = one WhatsApp number):
   - **"Sri Dental Care (Demo)"**
   - **"Aishwarya Boutique (Demo)"**
   Both will show **"Mock mode"** in the sidebar (no Meta number connected) —
   that's expected and is your honesty cue.

### B. Dental project settings (Settings page)

- Business name: `Sri Dental Care (Demo)` · Language: **Tanglish**
- Greeting: `Vanakkam! Sri Dental Care ku welcome nga. Eppadi help pannanum?`
- Services & prices (one per line, `Name | ₹`):
  ```
  Cleaning | 999
  Filling | 1500
  Root Canal | 4500
  Braces Consultation | 0
  ```
- Location: a sample address clearly marked demo · Timings: `Open 10 AM–8 PM, Sunday holiday (sample)`
- Toggles ON: **Booking**, **Reminders**, **Review request**
- Human-help keyword: `human`

### C. Boutique project settings

- Business name: `Aishwarya Boutique (Demo)` · Language: **Tanglish**
- Greeting: `Vanakkam! Aishwarya Boutique ku welcome nga. Enna paakanum?`
- Services & prices (used as price list in chat):
  ```
  Cotton Saree | 1499
  Silk Saree | 4999
  Kurti | 899
  Blouse Stitching | 499
  ```
- Booking OFF (boutique demo is catalogue + enquiry), Reminders OFF,
  Review ON. Human-help keyword: `human`

### D. Products (boutique catalogue — Products page)

Add 4–6 products with SKU + price, e.g. `SAREE-COTTON-01` Cotton Saree ₹1,499 ·
`SAREE-SILK-01` Silk Saree ₹4,999 · `KURTI-01` Kurti ₹899. **Do not click
"Sync to Meta catalogue"** in mock mode — it will fail without a connected
catalogue; showing the product list itself is the demo point.

### E. Templates (Templates page)

The default pack provisions automatically: `appointment_confirmation`,
`appointment_reminder`, `review_request`, `festive_offer`. On a real tenant
they sit at **pending** until Meta approves — that's correct, show the status
and explain it. (Only the local seeded demo has reminder/review/offer
pre-marked approved.) Do not click Submit-to-Meta during a client demo.
Full Tamil+English copy, categories and costs: `template-pack-tamil.md` —
keep it open; if the owner asks "message eppadi irukkum?", read the actual
Tamil copy, don't improvise.

### F. Sample contacts (Contacts page — fictional people only)

Import via CSV (name, phone, tags) using clearly fictional names and
non-real numbers (e.g. 90000-series sample numbers you control or obviously
dummy ones — never a real customer's number in a demo):

```
Priya (Demo), 919000000101, demo
Karthik (Demo), 919000000102, demo
Meena (Demo), 919000000103, demo
```

The simulator chats as the **first saved contact**, so make sure at least one
contact exists in the project you demo. Note the opt-in/STOP column — point
it out in the talk track. Tag at least the demo contacts so the campaign
preview audience is non-empty; mark one contact opted-out if the UI allows,
so "excluded" in preview is visible and explainable.

### G. Saved replies + campaign draft + report range (prepare, don't improvise)

- **Saved replies (Inbox):** confirm the Tanglish presets are present
  (price list, location/timings, booking, review ask) and reflect demo
  settings. If owner-saved snippets exist, save one boutique reply:
  `Vanakkam nga, cotton saree ₹1,499-la irundhu start aagum. Photo anuppava?`
- **Campaign draft (Campaigns):** create — but do not send — a draft
  `Pongal offer (Demo)` on `festive_offer` to the demo tag. Run **Preview**
  before the call; it must show recipients, excluded (opted-out), unit +
  total cost and wallet state with real numbers. If it shows ₹0/0, skip the
  live click (reality 4 above).
- **Reports:** set the range you will show (e.g. last 30 days, IST) and
  check the plain-language owner summary line renders. Empty demo data =
  show the format and switch to the illustrative worked example; label it
  example, never "oru client result".

### H. Local seeded alternative (zero setup, booking guaranteed)

Locally (`SEED_DEMO` not false, empty store) the app seeds one demo tenant
on Growth with **two** mock projects — "Akspira Dental Care (Demo)" and
"Akspira Boutique (Demo)" — through the same day-1 pack import a real setup
uses (`src/modules/day1-packs.ts`): sample settings/products, saved replies,
demo contacts/bookings/threads, some templates demo-approved and some left
pending so both states are visible. Login is documented in the README
(local only). Seeding is one-shot/idempotent: a second seed changes nothing.
Best fallback if staging simulator or plan state is uncertain. This seed
does **not** exist on production staging (`SEED_DEMO=false` is enforced
there) — don't try that login live.

**Mock labelling to point at, not hide:** business names carry "(Demo)",
phone/WABA ids start `demo-`, contacts are "… Demo" with `demo-seed`
opt-in source, review links are `example.com`, timings say "(Sample demo)",
and no Meta token is connected. If any of that is missing on screen, you
are not looking at the demo tenant — stop and check before showing data.

### I. Salon variant (pack import, not a third seeded project)

For a salon prospect, import the salon day-1 pack into a fresh project
(`importDay1Pack(ctx, project, 'salon', …)`; no UI button yet — see
`pre-approval-work-2026-12-29.md` Team A gaps). For a mock demo only, apply
the sample settings/products (`mockDemo: true`); for a real client, import
templates/flow/saved replies only and confirm the owner's real prices,
location and review link before applying any suggested settings. Salon
templates (`rebook_reminder_offer`, `package_balance_reminder`,
`bridal_enquiry_followup`) start **pending** like every real template.
Guided salon run: simulator `hi` → Price List (haircut/colour/facial/bridal
trial) → Book Appointment → name → Facial → future slot → Bookings page;
then Templates (pending = Meta approval wait) and a campaign **preview
only** of `rebook_reminder_offer` to the `rebook-due` tag. Pack trigger
words like "bridal"/"collection" are demo-script cues; the live engine
menu is hi/price/book/location/human/STOP — don't promise extra triggers.

## The 10-minute talk track (Tanglish, natural — not an ad)

**0:00–1:00 — Honesty + frame.**
> "Sir/Madam, first oru vishayam clear-a sollidren — idhu demo mode. Ippo
> real WhatsApp message pogadhu. Meta approval mudinjadhum unga number
> connect panni live aagum. Unga ippo irukura number app-laye irukkum;
> bot-ku pudhu SIM number dhaan use pannuvom. Ippo unga customer eppadi
> experience pannuvanga nu full-a kaatren."

**1:00–3:30 — Dental: customer books alone (Flows simulator, dental project).**
Type as the customer, slowly, narrating each reply:
`hi` → menu varum → `Price List` (services + rate) → `Book Appointment` →
name → service number → future date/time inside opening hours → confirmation.
> "Paatheengala — receptionist phone edukka thevaiye illa. Night 11 manikku
> kooda customer book panniduvaanga. Booking unga Bookings page-la vandhurum."
Switch to **Bookings** page, show the new booking.

**3:30–4:30 — Reminder + review (Templates page).**
Show `appointment_reminder` and `review_request`; open the Tamil copy from
the template pack if asked.
> "Appointment-ku munnadi reminder automatic-a pogum, so no-show kammi
> aagum. Treatment mudinjadhum review request pogum — Google review
> perugum. Idhellam Meta approve panna template vazhiya dhaan pogum, adhaan
> status 'pending' nu kaatuthu — approval vandha udane live. Review
> message-ku marketing rate dhaan budget pannanum, adha naan munnaadiye
> sollidren, surprise charge varadhu."

**4:30–6:00 — Boutique: catalogue, enquiry, saved reply (switch project).**
Simulator: `hi` → `Price List`. Then **Products** page: show catalogue items.
Then **Inbox**: open a conversation (or explain the empty/mock state) and
insert a saved reply — price/location in two taps, in the customer's language.
> "Boutique-ku booking thevai illa — customer rate paapanga, catalogue
> paapanga, order enquiry vandha unga Inbox-la varum. Staff ovvoru vaati
> type panna thevai illa — ready reply rendu tap-la pogum. Customer 'human'
> nu sonna bot niruthidum, staff direct-a pesalam. STOP sonna udane
> message niruthidum — spam complaint varadhu."

**6:00–7:30 — Campaign preview, not campaign send (Campaigns page).**
Open the prepared draft, click **Preview** only.
> "Offer anuppa munnadi idhu dhaan mukkiyam — evlo perukku pogum, opt-out
> pannavanga evlo peru exclude aagirukaanga, total cost evlo, wallet-la
> balance podhuma nu ellame send panna munnadiye theriyum. Neenga ok
> sonna dhaan send aagum. Opt-in pannavangalukku mattum dhaan offer pogum;
> pazhaya list ellarukkum blast panna number-eh risk aagum, adha naan
> panna maaten."

Point at the coupon code in the template (`PONGAL15`): "Indha code dhaan
campaign-la evlo sale vandhuchu nu prove pannum."

**7:30–9:00 — Owner report (Reports page + worked example).**
Show the report range + summary line; if demo data is thin, switch to
`owner-outcome-report.md` illustrative dental/boutique example and label it.
> "Owner-a neenga maasam paakaradhu idhu dhaan — evlo enquiry, evlo
> booking, no-show evlo, review evlo pudhusaa, campaign code-la evlo sale,
> Meta charge evlo. Message count mattum kaatti bill anuppa maaten;
> booking-um sale-um dhaan report."

Contacts opt-in column + Dashboard counts only if time remains.

**9:00–10:00 — Close, no overpromise.**
> "Live aaga rendu vishayam venum: Meta business verification approval,
> apram unga pudhu SIM number connect panradhu. Adhu mudiyura varaikkum
> naan setup ellam ready panni veippen — menu, price list, template,
> counter QR, staff training. Price: [Starter ₹2,500 / Growth ₹4,999 /
> Premium ₹7,999] + Meta oda per-message charge actuals separate-a varum,
> markup illa, bill-la theriyum. Venumna unga business details vechu oru
> demo project ready panni kaatren, apram decide pannunga."

Do not quote per-message rates as final until Meta India pricing is verified
in Meta's dashboard (`META_RATES_VERIFIED`); researched planning rates are
in `template-pack-tamil.md`, flagged verify.

## Objection handling — DIY price (AiSensy / Wati / Interakt)

Researched Dec 2026 list prices (re-check live page before quoting a
competitor; GST treatment varies by vendor): AiSensy Basic ₹1,500/mo
(chatbot flows +₹2,500 add-on, message markup ~26%), Wati Growth ₹2,999/mo,
Interakt Growth ₹2,799/mo +GST. Akspira: Starter ₹2,500 / Growth ₹4,999 /
Premium ₹7,999 + Meta actuals, no markup.

**"AiSensy ₹1,500 dhaane, neenga ₹4,999 kekuringa?"**
> "Correct nga, software mattum paatha avanga cheap dhaan. Aana andha
> ₹1,500-la booking flow ready-a varadhu — chatbot separate add-on, setup,
> template approval, Tanglish copy, staff training ellame neenga dhaan
> pannanum. En package-la adhellam naan panni tharen: number connect,
> menu + price list, booking + reminder + review template approve panni,
> counter QR vechu opt-in collect panni, staff-ku train panni, maasam
> report tharen. Neenga panna time irundha DIY-eh better, naane solluven.
> Time illa, booking dhaan mukkiyam na, idhu dhaan value."

**"Wati / Interakt periya company aache?"**
> "Aama nga, periya company, features adhigam. Aana unga dental/boutique-ku
> thevaiyaana booking-reminder-review Tanglish-la ready panni tharadhu
> avanga panna maanga — login tharuvanga, neenga dhaan set pannanum.
> Problem vandha Tamil-la pesi solve panra aal venumna, adhu dhaan naan."

**"Meta charge separate-a? Ellame included nu nenachen."**
> "Meta charge yaar kitta ponaalum varum nga — avanga adhu mela markup
> vechu vaanguvanga. Naan actuals mattum, bill-la per-message theriyum.
> Example: reminder message ~14 paise GST oda, offer message ~₹1.02 —
> idhu researched rate, live poga munnadi Meta dashboard-la verify panni
> solluven." (Verify first; see template pack.)

**"Premium ₹7,999 edhukku?" — caveat, say it straight.**
Premium only has honest content if Karuna **runs the monthly campaign**
(copy, list cleaning, paced send, coupon tracking, report). If she will not
run campaigns that month for that client, do not sell Premium as DIY
software — sell Growth + a per-campaign fee (Karuna sets the fee before
quoting; no invented number in the demo).
> "Premium-na naan maasam oru campaign ready panni, opt-in list clean
> panni, anuppi, code-la evlo sale vandhuchu nu report tharen. Adhu
> venamna Growth podhum, campaign venumna appappa separate-a pannikalam."

**"Sales guarantee pannuvingala?"**
> "Panna maaten nga. Reply speed, reminder, follow-up — idhu naan
> guarantee pannuven. Sale unga offer-um service-um poruthu. Adhaan
> coupon code vechu prove panna mudiyura alavukku mattum report-la
> kaatren."

## Checklist before every client demo

- [ ] Wake staging: open web + `GET /health` on API, wait for `ok:true`;
      log in once so the first client-visible load is fast.
- [ ] Simulator actually works today (send `hi` in Flows) — if production
      mode disabled it, switch to local seeded demo / recording **before**
      the call, not during.
- [ ] Demo tenant plan = Growth (booking not plan-gated); dental Booking /
      Reminders / Review toggles ON; boutique products present.
- [ ] Saved replies present + reflect settings; campaign draft Preview shows
      real recipients/excluded/cost (not ₹0/0) or live click is skipped;
      Reports range + summary line checked.
- [ ] Sample contacts are fictional; no real client data anywhere on screen;
      browser tabs/notifications clean; other clients' names not visible.
- [ ] Templates show pending (expected) — ready to explain, not apologise;
      template pack + owner report example open in tabs.
- [ ] Sidebar shows "Mock mode" — honesty line ready; no claim of real sends;
      fresh-SIM number line ready (main number stays on the app).
- [ ] Prices you'll quote are the current package prices; per-message Meta
      charges described as separate actuals, rates flagged verify; Premium
      quoted only with managed-campaign caveat.
- [ ] Backup: screenshots/recording of the flow on your phone in case
      staging sleeps or network drops mid-demo.
