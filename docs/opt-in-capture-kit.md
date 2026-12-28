# Opt-in Capture Kit — Counter QR, wa.me Link, Consent, STOP

Pilot-ready kit for a Tamil local business (dental / salon / boutique / retail).
Use it **before** any template or campaign send. No opt-in = no marketing
message, however old or friendly the customer list is.

> **Honest status (28 Dec 2026):** Akspira WhatsApp is in mock mode until Meta
> Business Verification + App Review are approved and a real client number is
> connected. This kit is ready to print/prepare now; it does not mean live
> WhatsApp sending is approved today. See `pilot-launch-checklist-2026-12-28.md`.

## 1. The one rule staff must remember

Customer first message pannina dhaan chat start aagum. Offer / festive /
win-back message anuppa, customer munnaadiye **"aama, anuppunga"** nu
sollirukkanum. Number bill-la irukku, pazhaya customer, group-la irukaanga —
idhu ellame opt-in kedayaadhu.

Two separate permissions — don't mix them:

| Permission | Covers | Example |
|---|---|---|
| **Service** | Booking confirmation, reminder, order update for something they asked for | "Appointment confirm pannunga, reminder anuppunga" |
| **Offers (marketing)** | Festive offer, new stock, win-back, review request* | "Offer vandha WhatsApp-la sollunga" |

\* Budget review requests as marketing until Meta approves the template in a
category — see `template-pack-tamil.md`.

## 2. Counter QR stand — exact copy

Print A5/A6, laminate, keep at billing counter + waiting area. Big QR,
few words. Replace `[Business Name]` and the number; test the QR with two
different phones before printing.

**Tamil (main line):**
> **WhatsApp-la book pannunga**
> QR scan pannunga — price, timing, appointment ellame WhatsApp-la theriyum.
> Offer message venumna, chat-la "OFFER" nu anuppunga. Vendamna eppo venumnaalum STOP nu anuppalam.

**Tanglish (if the shop's customers read Roman Tamil better):**
> **WhatsApp-la book pannunga**
> QR scan pannunga — price, timing, appointment ellame WhatsApp-la.
> Offer venumna "OFFER" nu anuppunga. Vendamna STOP anuppunga, udane niruthiduvom.

**English (small line at the bottom):**
> Scan to chat with [Business Name] on WhatsApp. Send OFFER for offers,
> STOP anytime to opt out.

Do **not** write "scan for free gift / discount guaranteed" unless the owner
will actually honour it for every scan — that one line creates the first
complaint and the first block.

## 3. wa.me link — format + prefilled text

Format (client's API number, country code, no `+`, no spaces):

```
https://wa.me/91XXXXXXXXXX?text=<URL-encoded message>
```

Ready prefilled texts (copy, then URL-encode spaces as `%20` — or paste the
plain text into any QR/link generator and let it encode; always test-tap):

| Use | Prefilled text customer sends |
|---|---|
| Dental booking | `Vanakkam, appointment book pannanum` |
| Salon booking | `Vanakkam, haircut / facial appointment venum` |
| Boutique price | `Vanakkam, indha saree price sollunga` |
| General enquiry | `Vanakkam, details venum` |
| Offer opt-in | `OFFER` |
| Review (after visit) | `Vanakkam, review poda link anuppunga` |

Example (dummy number — never print a dummy):
`https://wa.me/919000000000?text=Vanakkam%2C%20appointment%20book%20pannanum`

Where to put the link: Google Business Profile (website/chat link field where
available), Instagram bio, shop board, bill footer, visiting card back.
One number everywhere — the API number, not staff personal numbers.

**Important:** the customer tapping and sending that first message opens a
24-hour service window for replies. It is consent to *reply to that enquiry*,
not automatic consent to monthly offers. Ask for offer permission inside the
chat (script below) and record the answer.

## 4. Consent wording — forms, bill, booking register

Use on paper form / Google form / billing software note. Checkbox must start
**unticked**; customer ticks or says yes. Never pre-tick.

**Tamil:**
> ☐ [Business Name] enakku WhatsApp-la appointment confirmation, reminder
> anuppalam.
> ☐ Offer, pudhu stock, festival wishes WhatsApp-la anuppalam. Vendamna STOP
> nu anuppi eppo venumnaalum niruthalam nu enakku theriyum.

**English:**
> ☐ [Business Name] may send me WhatsApp appointment confirmations and
> reminders.
> ☐ [Business Name] may send me WhatsApp offers and updates. I can reply
> STOP anytime to opt out.

**Tanglish (staff reading it out):**
> "Madam/Sir, appointment reminder WhatsApp-la anuppava? Offer vandha adhayum
> sollava, illa reminder mattum podhuma? Vendamna STOP anuppina niruthiduvom."

## 5. Staff script (15 seconds, natural — not an ad)

**At billing / after service:**
> "Sir, adutha visit-ku munnaadi reminder WhatsApp-la anuppava? Number idhu
> dhaane? Offer ellam venumna adhayum anuppuvom, vendamna reminder mattum.
> Eppo vendamnaalum STOP nu anuppunga, avlodhaan."

**If they say no:**
> "Paravailla nga, no problem." — mark **no** in the register. Don't argue,
> don't ask again next visit unless they bring it up.

**If they ask "spam varuma?":**
> "Maasathukku rendu moonu message dhaan nga, adhum neenga ok sonna mattum.
> Vendamna STOP anuppunga, udane stop aagidum."

Only promise that frequency if the owner will actually keep it. Write the
owner's real cap here before use: **max ___ marketing messages/month.**

**On the phone:**
> "WhatsApp-la price list anuppava nga? Neenga 'hi' nu oru message anuppunga,
> naan details anupren. Offer venumna 'OFFER' nu anuppunga."

## 6. Consent proof — record every opt-in

For each contact keep: name, WhatsApp number, service yes/no, offers yes/no,
**source** (counter QR / wa.me link / form / billing counter / phone),
date + time, wording version (this doc, date), staff name. In Akspira, mark
the opt-in source on contact import/entry; keep the paper form or form-export
as backup. If a customer disputes a message, this record is the answer —
"avar pazhaya customer" is not.

Old lists: numbers collected years ago for billing/delivery are **not**
marketing opt-in. First contact to them, if any, must be a careful
permission ask through a channel they already expect (in person, bill, their
own enquiry) — not a festive blast. A blast to a stale list is how a new
number gets blocked, quality rating drops, and Meta restricts sending.

## 7. STOP handling — no exceptions

- Customer sends **STOP** → opt-out immediately, no more proactive messages.
  In Akspira this is automatic; staff also mark it in the register/CRM.
- Any clear wording counts, keyword or not: "vendam", "message anuppadheenga",
  "stop pannunga", angry reply, block. Staff manually opt them out the same
  day. Don't wait for the exact word STOP.
- No "sorry, one last offer" message. No re-adding next month. No sending
  from a staff personal number instead.
- If they have an upcoming appointment and STOP everything: stop proactive
  messages; they can still message you and get replies. If they only meant
  offers, they'll say so — then record service-only.
- **START / OFFER** again later = fresh opt-in; record source + date again.
- Check opt-outs before every campaign: audience preview must exclude
  opted-out contacts (see campaign preview in `demo-tenant-script.md`).

## 8. Number warning — read before connecting any number

**Karuna's main WhatsApp Business number (+91 91235 40915) stays on the
WhatsApp Business app. Never register it on the API.** It is the sales/support
number customers already know; API registration would take it out of the app.

For each client, pick one — explain it before setup day, not after:

| Option | What happens | Watch out |
|---|---|---|
| **Fresh SIM in client's name** (recommended pilot default) | New number only for API/bot; old shop/personal number stays on the app untouched | Customers don't know the new number yet — counter QR, Google profile, bill footer and staff script must push it. SIM must stay active/recharged; OTP + two-step PIN stay with client |
| **Migrate existing shop number to API** | Number leaves the WhatsApp Business app; chats move to Akspira inbox | App chat history/catalogue experience is lost; staff must learn the inbox; warn in writing and take explicit owner consent first. Assume app + API on the same number is **not** available in our pilot unless Meta confirms it for that exact setup |
| **Virtual number** (provider) | No physical SIM | Verify cost, ownership/exit, OTP delivery and display-name approval before promising; number must be client's to keep on exit |

Tanglish explanation for the owner:
> "Sir, unga ippo irukura number app-laye irukkum, adha thodave maatom.
> Bot-ku oru pudhu SIM number eduthu, adha WhatsApp system-la connect
> pannuvom. Customer QR scan panni andha number-ku message pannuvanga.
> Unga pazhaya chat, number ellam appadiye irukkum."

Client owns their number, OTP and two-step PIN. Karuna never asks for or
stores the PIN/password. On exit, number + contacts export go with the client.

## 9. Pre-launch check for this kit

- [ ] QR + wa.me link tested on 2 phones; prefilled text correct; number is
      the client's API number (not Karuna's main number, not staff personal)
- [ ] Counter stand + bill footer printed with STOP line
- [ ] Staff can say the 15-second script without reading; knows manual
      opt-out for "vendam" replies
- [ ] Consent record fields ready (source/date/staff); old list **not**
      imported as marketing opt-in
- [ ] Owner's monthly marketing cap written in §5 and agreed
- [ ] Number option (fresh SIM / migrate / virtual) chosen + explained;
      migration consent in writing if migrating
