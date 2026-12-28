# Template Pack — Tamil + English (Booking, Reminder, Review, Festive, Win-back, Price)

Copy-paste pack for Meta template submission. One template = one purpose.
Submit only after the client's number/display name path is clear; a template
sitting at **pending** is normal, **rejected** means fix and resubmit —
never send an unapproved template outside the 24-hour window.

> **Honest status (28 Dec 2026):** mock mode until Meta Business Verification
> + App Review pass. Rates below are from overnight research
> (`overnight-research-competitors-2026-12-28.md`, sources accessed
> 28 Dec 2026) — **verify in the Meta dashboard/rate card before billing any
> client** and only then set `META_RATES_VERIFIED=true`. Meta, not Akspira,
> decides each template's final category and approval.

## 1. Category expectation + cost (verify before quoting)

Researched India INR rates, effective 1 Oct 2026, per **delivered** message,
before GST: **marketing ₹0.8631 · utility ₹0.115 · service ₹0.115 after the
first 1,000 service replies/month/number free**; +18% GST → marketing
**₹1.0185**, utility/service **₹0.1357**. Meta can re-categorise a template
that looks promotional — a "utility" template with offer copy becomes
marketing at ~7.5× the price.

| Template | Expected category | Budget at | Why |
|---|---|---|---|
| `booking_confirmation` | Utility | ₹0.115 +GST | Update about a booking they made |
| `appointment_reminder` | Utility | ₹0.115 +GST | Reminder for a booked slot; no offer inside |
| `review_request` | **Marketing (expect it)** | ₹0.8631 +GST | Promotes the business; budget high, happy if utility |
| `festive_offer` | Marketing | ₹0.8631 +GST | Offer/greeting blast |
| `winback_offer` | Marketing | ₹0.8631 +GST | Re-engagement |
| `price_enquiry_followup` | **Marketing (expect it)** | ₹0.8631 +GST | Outside 24h window; inside window use a free-form saved reply instead (service) |

**Worked cost example (verify rates first):** a dental month with 100
confirmations + 100 reminders (utility) = 200 × ₹0.115 = ₹23.00, +GST
**₹27.14**. Add 100 review requests at marketing = 100 × ₹0.8631 = ₹86.31,
+GST **₹101.85**. One festive send to 500 opted-in customers = 500 × ₹0.8631
= ₹431.55, +GST **₹509.23**. Full-month examples: dental Growth ≈ ₹591 Meta
charges; boutique Premium ≈ ₹2,145 (research §6.2–6.3, same verify caveat).
Akspira package (₹2,500/₹4,999/₹7,999) is separate; Meta charges are actuals,
no markup — that is the pitch, so the bill must show it.

## 2. The templates

Variables are `{{1}} {{2}} …` in order. Give Meta a realistic sample value
for every variable. Keep the business name in the copy — a template that
could be from anyone looks like spam. Language: submit the Tamil-script copy
as Tamil (`ta`) and the English copy as English (`en`) as separate templates
(e.g. `appointment_reminder` / `appointment_reminder_en`); Tanglish
(Roman Tamil) is for in-window saved replies and chat, and if submitted as a
template, expect Meta to judge it under the language you declare — don't
declare Tamil and send Roman script hoping nobody checks.

### 2.1 `booking_confirmation` — utility expected

Variables: `{{1}}` name · `{{2}}` business · `{{3}}` service ·
`{{4}}` date · `{{5}}` time
Samples: Priya · Sri Dental Care · Cleaning · 30 Dec 2026 · 11:00 AM

Tamil:
> வணக்கம் {{1}}, {{2}}-ல் உங்கள் {{3}} appointment confirm ஆகிவிட்டது.
> தேதி: {{4}}, நேரம்: {{5}}. மாற்றம் வேண்டுமென்றால் இந்த chat-லேயே reply
> பண்ணுங்கள்.

English:
> Vanakkam {{1}}, your {{3}} appointment at {{2}} is confirmed for
> {{4}} at {{5}}. Reply here if you need any change.

Tanglish (saved-reply / in-window use):
> Vanakkam {{1}}, {{2}}-la unga {{3}} appointment confirm aagiduchu.
> Date: {{4}}, time: {{5}}. Change venumna indha chat-laye reply pannunga.

### 2.2 `appointment_reminder` — utility expected

Variables: `{{1}}` name · `{{2}}` business · `{{3}}` service ·
`{{4}}` date · `{{5}}` time
Samples: Priya · Sri Dental Care · Cleaning · 30 Dec 2026 · 11:00 AM

Tamil:
> வணக்கம் {{1}}, நினைவூட்டல்: {{2}}-ல் {{3}} appointment {{4}} {{5}}-க்கு
> இருக்கிறது. வர முடியாவிட்டால் reply பண்ணுங்கள், வேறு நேரம் பார்க்கலாம்.

English:
> Vanakkam {{1}}, reminder: your {{3}} appointment at {{2}} is on
> {{4}} at {{5}}. Reply here if you cannot come, we will reschedule.

No offer, no "20% off cleaning" inside a reminder — that one line can flip
it to marketing or get it rejected.

### 2.3 `review_request` — marketing expected

Variables: `{{1}}` name · `{{2}}` business · `{{3}}` review link
(full `https://` Google review URL — no shortener)
Samples: Priya · Sri Dental Care · https://g.page/r/example/review

Tamil:
> வணக்கம் {{1}}, {{2}}-க்கு வந்ததற்கு நன்றி. உங்கள் அனுபவம் நன்றாக
> இருந்தால் ஒரு Google review போடுங்கள், எங்களுக்கு ரொம்ப help ஆகும்:
> {{3}} . Message வேண்டாமென்றால் STOP என reply பண்ணுங்கள்.

English:
> Vanakkam {{1}}, thank you for visiting {{2}}. If your experience was
> good, a Google review would help us a lot: {{3}} . Reply STOP to opt out.

Send only after a completed visit, once. Don't offer a gift/discount for a
5-star review — that breaks Google policy and the trust you're selling.

### 2.4 `festive_offer` — marketing

Variables: `{{1}}` name · `{{2}}` business · `{{3}}` festival ·
`{{4}}` offer · `{{5}}` last date · `{{6}}` coupon code
Samples: Priya · Aishwarya Boutique · Pongal · flat 15% off sarees ·
14 Jan 2027 · PONGAL15

Tamil:
> வணக்கம் {{1}}, {{2}} சார்பாக {{3}} வாழ்த்துகள்! {{4}} — {{5}} வரை
> மட்டும். கடைக்கு வரும்போது {{6}} code சொல்லுங்கள். வேண்டாமென்றால் STOP
> என reply பண்ணுங்கள்.

English:
> Vanakkam {{1}}, {{3}} wishes from {{2}}! {{4}}, only till {{5}}.
> Mention code {{6}} at the shop. Reply STOP to opt out.

Coupon code is not decoration — it is how the owner report proves the
campaign worked (`owner-outcome-report.md`). Every campaign, new code.

### 2.5 `winback_offer` — marketing

Variables: `{{1}}` name · `{{2}}` business · `{{3}}` last service/item ·
`{{4}}` offer · `{{5}}` coupon code
Samples: Priya · Sri Dental Care · cleaning · free check-up this month ·
RETURN1

Tamil:
> வணக்கம் {{1}}, {{2}}-ல் கடைசியாக {{3}} பண்ணி கொஞ்ச நாள் ஆகிவிட்டது.
> உங்களுக்காக {{4}}. வரும்போது {{5}} code சொல்லுங்கள். வேண்டாமென்றால்
> STOP என reply பண்ணுங்கள்.

English:
> Vanakkam {{1}}, it has been a while since your {{3}} at {{2}}. For you:
> {{4}}. Mention code {{5}} when you come. Reply STOP to opt out.

Win-back only to opted-in customers who actually visited (30–90 days lapsed,
owner decides). "We miss you" to someone who never came reads as spam and
gets blocked.

### 2.6 `price_enquiry_followup` — marketing expected; prefer in-window reply

First choice: inside the 24-hour window, answer price enquiries with a
free-form **saved reply** (service message; first 1,000/month/number free
per research — verify). Template only when the window has closed and the
customer had asked for the price.

Variables: `{{1}}` name · `{{2}}` business · `{{3}}` item/service ·
`{{4}}` price · `{{5}}` coupon/next step
Samples: Meena · Aishwarya Boutique · Cotton Saree · ₹1,499 · reply YES to reserve

Tamil:
> வணக்கம் {{1}}, நீங்கள் கேட்ட {{3}} விலை {{4}} — {{2}}. {{5}}.
> வேண்டாமென்றால் STOP என reply பண்ணுங்கள்.

English:
> Vanakkam {{1}}, the {{3}} you asked about is {{4}} at {{2}}. {{5}}.
> Reply STOP to opt out.

## 3. Approval tips (fewer rejection loops)

- Name: lowercase + underscore only (`appointment_reminder`), no spaces,
  no version spam (`reminder_final2`). Edit = re-review; clone-to-edit the
  rejected one, fix the stated reason, resubmit once — don't resubmit the
  identical text repeatedly.
- Variables sequential from `{{1}}`, each with a realistic sample; don't
  start or end the body with a variable alone; keep variable count low.
- Category honesty: offer/discount/review/win-back = marketing. Trying to
  sneak them as utility risks re-categorisation at marketing price anyway,
  plus template quality damage.
- Every marketing template carries the STOP line. Every template names the
  business. No ALL CAPS, no "!!!", no fake urgency ("last chance!!!" weekly),
  no shortened/suspicious links, no other brand's name/trademark.
- Display name must match the real business first — template approval on a
  mismatched name still leaves the number showing as a bare number.
- Approval usually within ~24h per research, but Meta decides; never promise
  a client a go-live date that depends on it. Pre-submit the pack early in
  onboarding so approval wait overlaps setup/training.
- After approval, watch template quality (GREEN/YELLOW/RED in Meta) and
  blocks/reports. YELLOW = pause that template, check audience opt-in and
  copy before sending again. First campaign to a small, recent, opted-in
  slice — not the full old list on day one (new-number messaging limits and
  per-user marketing caps also bite; see research §2.3).
- Keep 2–3 approved variants per vertical ready (dental/salon/boutique) so a
  rejection doesn't stall a pilot.

## 4. What not to promise

- "Template kandippa approve aagum / utility rate-la dhaan varum" — Meta
  decides category + approval.
- "Review request free/cheap" — budget marketing rate until approved otherwise.
- "Bulk message ellarukkum day one" — opt-in, quality rating and messaging
  limits apply. Pace first sends.
- Any per-message rate as final until verified in Meta's own dashboard for
  that account (research rates are a planning basis, flagged verify).


## 5. Day-1 vertical packs in code (dental / boutique / salon)

`src/modules/day1-packs.ts` ships JSON-shaped packs (`DAY1_PACKS`) plus
`validateDay1Pack` / `parseDay1Pack` / `importDay1Pack`. Importing a pack
into a project provisions the generic pack (§2 names) **plus** three
vertical templates, a flow record and saved replies — all templates
**pending**, re-import is a no-op and never resets Meta approval state.
Sample settings/products are applied only on explicit opt-in (mock demo,
or owner-confirmed); demo self-approval outside the local mock seed is
rejected in code. There is no HTTP/UI import button yet — onboarding calls
the function (or the demo seed does) until that surface is built.

| Vertical | Extra templates (category) | Audience tags |
|---|---|---|
| Dental | `cleaning_due_reminder` (marketing), `post_treatment_care` (utility), `winback_checkup_offer` (marketing) | regular, cleaning-due, braces |
| Boutique | `new_collection_alert` (marketing), `order_ready_pickup` (utility), `stitching_ready_reminder` (utility) | regular, new-collection, stitching |
| Salon | `rebook_reminder_offer` (marketing), `package_balance_reminder` (utility), `bridal_enquiry_followup` (marketing) | regular, rebook-due, bridal, package |

Validation mirrors §3 before any write: lowercase_underscore names, no
generic-pack collision, sequential `{{1}}..{{n}}` each once with matching
`paramLabels` + realistic `sampleParams`, marketing bodies carry the STOP
line, no `!!!`/shortened links, body ≤1024 chars and never starting/ending
with a variable. Bodies are Tanglish (Roman Tamil) like the generic pack —
submit under the language you declare and expect Meta to judge category
and approval (§1/§4 still apply; budget review/win-back/rebook as
marketing). Each pack also carries a `guidedDemo` talk track and a
`sampleNote`; sample prices/address/review link must be replaced with the
owner's real details before live use.
