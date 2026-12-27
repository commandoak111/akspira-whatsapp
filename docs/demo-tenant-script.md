# Demo Tenant Script — Dental + Boutique (Mock Mode)

A repeatable 10-minute client demo on staging
(web: https://akspira-whatsapp.pages.dev · API:
https://akspira-whatsapp-api.onrender.com), plus the one-time setup behind it.
Everything here is **mock mode**: no real WhatsApp messages are sent until
Meta Business Verification + App Review are approved and a real number is
connected. Say that out loud in every demo (honesty line below).

## Read this first — three staging realities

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
it out in the talk track.

### G. Local seeded alternative (zero setup, booking guaranteed)

Locally (`SEED_DEMO` not false, empty store) the app seeds
"Akspira Dental Care (Demo)" on Growth with services, approved
reminder/review/offer templates, products and one demo contact — login is
documented in the README (local only). Best fallback if staging simulator
or plan state is uncertain. This seed does **not** exist on production
staging (`SEED_DEMO=false` is enforced there) — don't try that login live.

## The 10-minute talk track (Tanglish, natural — not an ad)

**0:00–1:00 — Honesty + frame.**
> "Sir/Madam, first oru vishayam clear-a sollidren — idhu demo mode. Ippo
> real WhatsApp message pogadhu. Meta approval mudinjadhum unga number
> connect panni live aagum. Ippo unga customer eppadi experience pannuvanga
> nu full-a kaatren."

**1:00–4:00 — Dental: customer books alone (Flows simulator, dental project).**
Type as the customer, slowly, narrating each reply:
`hi` → menu varum → `Price List` (services + rate) → `Book Appointment` →
name → service number → future date/time inside opening hours → confirmation.
> "Paatheengala — receptionist phone edukka thevaiye illa. Night 11 manikku
> kooda customer book panniduvaanga. Booking unga Bookings page-la vandhurum."
Switch to **Bookings** page, show the new booking.

**4:00–5:30 — Reminder + review (Templates page).**
Show `appointment_reminder` and `review_request`.
> "Appointment-ku munnadi reminder automatic-a pogum, so no-show kammi
> aagum. Treatment mudinjadhum review request pogum — Google review
> perugum. Idhellam Meta approve panna template vazhiya dhaan pogum, adhaan
> status 'pending' nu kaatuthu — approval vandha udane live."

**5:30–7:30 — Boutique: catalogue + enquiry (switch project).**
Simulator: `hi` → `Price List`. Then **Products** page: show catalogue items.
> "Boutique-ku booking thevai illa — customer rate paapanga, catalogue
> paapanga, order enquiry vandha unga Inbox-la varum. Neenga reply panna
> podhum."
Show **Inbox** (empty/mock state is fine — explain real chats land here,
> staff reply from one place, `human` keyword hands off from bot to staff).
Type `human` in simulator if time permits; type `STOP` only if asked about
spam — show opt-out is automatic.

**7:30–9:00 — Owner view (Dashboard + Contacts + Reports).**
> "Owner-a neenga paakaradhu idhu dhaan — evlo enquiry, evlo booking, yaar
> opt-out pannanga. Staff yaar reply pannanga nu kooda theriyum."
Contacts: show opt-in column. Dashboard: counts. Keep it quick.

**9:00–10:00 — Close, no overpromise.**
> "Live aaga rendu vishayam venum: Meta business verification approval,
> apram unga WhatsApp number connect panradhu. Adhu mudiyura varaikkum
> naan setup ellam ready panni veippen. Price pathi sollanum na — [package
> price] + Meta oda per-message charge separate-a varum, adhu unga usage
> poruthu. Venumna unga business details vechu oru demo project ready panni
> kaatren, apram decide pannunga."

Do not quote per-message rates as final until Meta India pricing is verified
(config rates are placeholders — `META_RATES_VERIFIED`).

## Checklist before every client demo

- [ ] Wake staging: open web + `GET /health` on API, wait for `ok:true`;
      log in once so the first client-visible load is fast.
- [ ] Simulator actually works today (send `hi` in Flows) — if production
      mode disabled it, switch to local seeded demo / recording **before**
      the call, not during.
- [ ] Demo tenant plan = Growth (booking not plan-gated); dental Booking /
      Reminders / Review toggles ON; boutique products present.
- [ ] Sample contacts are fictional; no real client data anywhere on screen;
      browser tabs/notifications clean; other clients' names not visible.
- [ ] Templates show pending (expected) — ready to explain, not apologise.
- [ ] Sidebar shows "Mock mode" — honesty line ready; no claim of real sends.
- [ ] Prices you'll quote are the current package prices; per-message Meta
      charges described as separate + usage-based, not as a fixed quote.
- [ ] Backup: screenshots/recording of the flow on your phone in case
      staging sleeps or network drops mid-demo.
