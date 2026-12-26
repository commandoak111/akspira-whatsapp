# Akspira WhatsApp — MVP Skeleton

Original Akspira design. Not a copy of AiSensy UI/branding/layout.

**Prototype reference only.** Production stack locked 26 Dec 2026: Angular + .NET + PostgreSQL + SignalR + Hangfire (Karuna's strength). Use this skeleton for screens/flows/schema reference; build production fresh in Angular/.NET.

## Run
```bash
cd ~/workspace/akspira-whatsapp-app
npm start
# open http://localhost:4173
```
No dependencies, no real Meta credentials, no payment, no deploy.

## What works (mock)
- Dashboard: KPIs, setup checklist, recent leads
- Inbox: conversations, send mock reply, tags/attributes panel
- Contacts: table, search, tags, lead stage
- Flows: booking flow simulator (Hi → Price/Book/Location → name/treatment/date → confirmation)
- Templates: confirmation/reminder/review cards, approval status mock
- Campaigns: broadcast draft, audience, cost estimate (Meta actuals separate)
- Settings: project/WABA/catalogue placeholders, KYC status, package
- Webhook stub: `GET /webhook?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...`, `POST /webhook` logs payload, keyword auto-reply logic in `server/webhook.js`
- Send API mock: `POST /api/send` returns mock message id

## Architecture
- Frontend: vanilla HTML/CSS/JS in `public/` (reference for the Angular production UI)
- Server: Node http, no deps, `server/index.js`
- DB schema: PostgreSQL DDL `db/schema.sql` (clients/projects/WABA/contacts/messages/templates/flows/campaigns/wallet)
- Docs: `docs/meta-integration.md`

## Gaps / next
Meta Cloud API token via secure entry, embedded signup/WABA onboarding, template sync, catalogue connect, queue/retry, auth/roles, billing wallet, hosting/domain/privacy, app review.
