# Akspira WhatsApp Platform — Architecture & MVP Build Plan
Prepared 26 Dec 2026 evening, so tomorrow stays for calls/travel, not planning.

## Decision first: what this is (and is not)
- **Sell tomorrow on AiSensy** (once KYC/display name clears). Your own platform is the margin play later — it does not bypass Meta verification, so it must not delay first income.
- **MVP = one-business-type system that works end-to-end**, not an AiSensy clone. Clinics/salons/boutiques first: enquiry → instant reply → booking → reminder → review request.
- **Not in MVP:** visual flow-builder canvas, ads manager, payments, AI agent, multi-branch, Instagram DM. Each is a later paid upgrade, not a launch blocker.

## Stack — locked 26 Dec 2026 (Karuna's strength: Angular/.NET/PostgreSQL)
- Angular dashboard + .NET Web API + PostgreSQL. SignalR for live inbox updates, Hangfire for webhook/broadcast/reminder queues and retries.
- The Node/vanilla skeleton in `workspace/akspira-whatsapp-app/` is prototype reference only (screens, flows, schema ideas) — production is built fresh in Angular/.NET, not ported from Node.
- Meta WhatsApp Cloud API directly (no BSP in the middle once you're a Tech Provider / clients onboard their own WABA).
- Secrets (Meta tokens, webhook verify token) in server env / secure vault only — never in chat, never in client-side code.

## Core data model
`businesses` (client, plan, status) · `waba_accounts` (WABA id, phone-number id, display name, quality, tier) · `users` (owner/staff, role, business_id) · `contacts` (phone, name, tags, opt_in_at, opt_out_at, last_inbound_at) · `conversations` · `messages` (direction, type, template, status sent/delivered/read/failed, meta_message_id) · `templates` (name, category, language, status, body) · `flows` (keyword/button steps as JSON, versioned) · `bookings` (contact, service, slot, status) · `campaigns` + `campaign_recipients` · `wallet_ledger` (Meta cost per message, balance) · `audit_log` (who sent/changed what).

Rule: every row carries `business_id`; every query is scoped by it. One client's data leaking into another's inbox is the one unforgivable bug.

## Message flow
1. Customer messages → Meta webhook → verify signature → store message + contact (create if new) → open/refresh 24-hour service window.
2. Flow engine matches keyword/button → sends reply (text/buttons/list) inside the window; booking flow collects service → date → time → name → confirms.
3. Outside 24 hours: only approved templates (reminder, review, offer) — and only to contacts with recorded opt-in.
4. Status callbacks (delivered/read/failed) update `messages`; failures surface in dashboard, never silently dropped.
5. Broadcast: pick tag/segment → template → queue with rate limit → per-recipient status + cost in wallet ledger. STOP/opt-out honoured instantly and permanently.

## Screens (MVP only)
Login · Dashboard (today's enquiries, bookings, failed messages, wallet) · Inbox (live chat, reply, assign) · Contacts (tags, opt-in state, import CSV) · Templates (sync from Meta, status) · Flows (simple step editor, not canvas) · Bookings (list/calendar, confirm/cancel) · Campaigns (create, segment, send, report) · Settings (WABA connect, business hours, away message).

## Build order
- **Days 1–2:** Auth, businesses/users, DB schema, webhook receive + signature verify, contacts/messages stored.
- **Days 3–4:** Inbox UI + reply inside 24h window, template sync/send, keyword auto-replies.
- **Days 5–7:** Booking flow (buttons), reminders (scheduled template), review request, opt-out handling.
- **Days 8–10:** Campaigns + queue + wallet ledger, dashboard counts, hardening pass, demo business seeded.
- **Weeks 2–3 (client-usable):** Client onboarding flow, staff roles, CSV import, reports, error/alert handling, QA positive+negative like Venue testing, deploy + backup.

## Acceptance tests before any client touches it
- Webhook: valid message stored once (duplicate delivery does not double-reply); bad signature rejected.
- 24h rule: free-form reply blocked outside window with clear message; template path offered.
- Opt-out: STOP → no campaign/reminder ever again, even after re-import.
- Isolation: Business A cannot see/search/export Business B contacts or messages (test with direct IDs, not just UI).
- Money: campaign cost = recipients × Meta rate, ledger matches Meta bill; insufficient balance blocks send before, not after.
- Failure: Meta API error shows in dashboard with reason; retry does not double-send.

## Bottlenecks that are not coding
Meta app review / Tech Provider approval, each client's WABA + display-name verification, template approvals, privacy policy + domain, hosting cost. Start Meta paperwork in parallel with Week 1 — it, not code, sets the real launch date.

## Money gate
Build the 7–10 day prototype only alongside selling. First client advance (agency, on AiSensy) funds hosting/domain; platform clients come after the acceptance tests pass. Your time = calls, demos, client trust, deploy approval. Muse = code, QA, docs, follow-up drafts.
