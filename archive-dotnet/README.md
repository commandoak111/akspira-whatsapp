# Akspira WhatsApp Platform — Angular / .NET / PostgreSQL Skeleton (Day 1-2)

Original Akspira design. Not a copy of AiSensy UI/branding/layout.
Stack locked by Karuna (strong in Angular/.NET/PostgreSQL): Angular + .NET 8 Web API + PostgreSQL + SignalR + Hangfire.

## Status
Day 1-2 skeleton: solution structure, auth/roles design, multi-client isolation, Meta webhook verify/receive stub, mock send, domain models, SignalR hub stub, Hangfire job stubs, PostgreSQL schema/migrations, Angular feature components (original UI).
No real Meta credentials, no payment, no deploy, no external messages.

## Layout
- `backend/Akspira.WhatsApp.Api/` — .NET 8 Web API (Controllers, Models, Services, Hubs, Jobs, Data, Auth)
- `frontend/` — Angular standalone components (dashboard, inbox, contacts, flows, templates, campaigns, settings)
- `db/migrations/` — PostgreSQL DDL (001_init.sql)
- `docs/` — architecture, auth/isolation, Meta integration checklist
- `tests/` — skeleton validation script

## Run (on Karuna laptop with .NET 8 SDK + Node 20+)
Backend:
```bash
cd backend/Akspira.WhatsApp.Api
dotnet restore
dotnet run   # http://localhost:5080  (swagger in Development)
```
Frontend:
```bash
cd frontend
npm install
npm start    # http://localhost:4200
```
Database:
```bash
psql "$DATABASE_URL" -f db/migrations/001_init.sql
```
Secrets via user-secrets / environment only — never commit Meta tokens:
`Meta__VerifyToken`, `Meta__AppSecret`, `Meta__AccessToken`, `ConnectionStrings__Postgres`, `Jwt__Key`.

## Build check in this workspace
.NET SDK and Angular CLI are not installed in the Muse VM, so `dotnet build` / `ng build` could not run here.
`tests/validate-skeleton.mjs` checks file presence + JSON validity (run: `node tests/validate-skeleton.mjs`).
First task on Karuna laptop: `dotnet build` + `npm install && npm run build`, fix package versions if needed.

## Next steps
1. EF Core DbContext + migrations from schema; JWT auth endpoints + refresh tokens.
2. Meta embedded signup / WABA onboarding; encrypted token storage; webhook signature verification enforced.
3. Template sync/create, catalogue connect, flow engine execution, broadcast queue rate-limits.
4. Wallet debit per Meta category (marketing/utility/service), reconciliation report.
5. Hosting: Angular Cloudflare Pages, API Azure/VPS, Postgres Supabase/Neon; privacy policy + Meta app review.
