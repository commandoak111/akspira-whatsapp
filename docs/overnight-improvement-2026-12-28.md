# Overnight improvement — 2026-12-28

Started ~03:50 IST (22:20 UTC 2026-12-27). Karuna authorized continuous research + app improvement while asleep. Guardrails: no live WhatsApp sends, no registering main number, no secrets, no outreach, no spending/signups, no client promises. Push batched max twice overnight.

## Baseline
- v0.5.0, 139 tests, staging web https://akspira-whatsapp.pages.dev, API https://akspira-whatsapp-api.onrender.com
- UI audit all devices done, Venue icon exact, privacy/terms/data-deletion live.
- Meta Business Verification + App Review pending.

## Wave 1 — research + gap audit (in progress)
- Competitor BSP/agency features/pricing India, Meta policy/template/pricing, gaps vs app.
- Codebase gap audit: onboarding/demo, inbox, contacts, flows, templates, campaigns, bookings, reports, billing, a11y, performance, errors, security.
- QA audit: API/UI harness, load/security regression plan.

## Wave 2 — implement highest-value safe improvements (pending Wave 1)
## Wave 3 — exhaustive QA + fixes (pending)
## Final verification / push / deploy (pending)

### Wave 1 findings (verified by teams, coordinator to re-verify Wave2)
- Research: done-for-you positioning only; DIY competitors undercut. Meta India rates eff 1 Oct 2026 marketing ₹0.8631, utility/auth/service ₹0.115 +18% GST, first 1000 service/mo free (per research report, verify before billing). INR billing migration deadline 31 Dec 2026 — Karuna check. No-markup Meta actuals differentiator.
- Gap audit top: campaign confirm ₹0 bug, billing wallet/submit-reference dead end, contacts import skipped undefined, onboarding completeness, inbox saved replies/drafts, reports date/owner summary, template preview, demo seed, bookings today/manual, reliability/pagination.
- QA: 139/139, typecheck/build pass, staging health/ready/legal 200. High security: phoneNumberId claim hijack+persist poisoning, env-token fallback, platform-admin email registration. Medium: rate limit, JWT recheck, headers/CSP, media, idempotency, stale API legal pages, agent billing read.
- Reports: docs/overnight-research-competitors-2026-12-28.md, overnight-gap-audit-2026-12-28.md, overnight-qa-audit-2026-12-28.md

## Wave 2 — implement (in progress)
Lanes: Backend security/rates/APIs; Frontend product UI; Docs/demo/opt-in/template pack.

### Wave 2 done, coordinator verified
- Backend: security highs fixed, rates milli-paise marketing 86p/utility 12p debit, free 1000 service/mo, campaign preview truth, onboarding completeness API, contacts dry-run/tags, inbox server search/filters. 153/153 tests, typecheck OK.
- Frontend: campaign truth, billing wallet/submit-ref, contacts import/errors/tags/add-edit-optout, inbox Tanglish saved replies/drafts/triage, reports IST owner summary, template preview, bookings today/manual/reminder warning, onboarding 7-step, a11y, vendor chunk. Build JS 120.62kB gzip34.68 + react 140.87 gzip45.26 CSS24.65 gzip6.02. Screenshots screenshots-overnight/ 20 PNG.
- Docs: opt-in kit, Tamil template pack, owner outcome report, demo script updated, pilot launch checklist.
- Coordinator re-ran: 153 pass, typecheck, web build OK.

## Wave 3 — integration + exhaustive QA (in progress)

### Wave 3 done
- Frontend integration: agent gating, preview fields, dry-run import UI, completeness steps, server inbox search, suspended banner, service allowance. Build JS128.19 gzip36.85.
- Backend hardening: migration 009 waba/phone unique, headers+legal public, media sniff/host allowlist/size, idempotency bounded, rate limits, TRUST_PROXY hops, rich demo seed, v0.6.0. 166/166.
- QA PASS 166/166, smoke 79/80, load 0 errors. Low bugs: catalogId duplicate claim, Starter→Growth toggles off, staging stale pre-deploy + apple-touch-icon SPA fallback.
## Wave 4 — fix QA lows + web headers/docs + final push/deploy (in progress)

### Wave 4 done
- Catalog uniqueness, upgrade booking defaults, Pages _headers CSP/FB allowances, Venue apple icon/manifest, legal docs final, env/README v0.6.0, UI harness 33/33 hOverflow=0. 172/172 tests coordinator verified, build OK.
- Push attempt: GitHub approval timed out (Karuna asleep), action NOT performed. Repo staging synced locally, manifest 120 text files, PNG excluded connector limit. One approval tap on wake pushes + auto-deploy.
## Wave 5 — extra product depth while push waits (in progress)

### Wave 5 done, coordinator verified 177/177
- Saved replies backend CRUD + migration 011 + frontend migration/fallback; Products edit/delete/readiness; Audit facets; Flows presets dental/boutique/salon + validation + simulator quick taps. Build JS151.23 gzip42.99. Screenshots screenshots-wave5/.
- Repo staging re-synced, manifest 123 text files at /tmp/overnight-paths.nul (regenerate if needed). PNG icons excluded connector limit.

## Final state overnight
- Local v0.6.0 complete, NOT pushed/deployed: GitHub approval timed out while Karuna asleep. Staging still v0.5 stage4 health OK, privacy 200.
- On wake: approve one GitHub push (123 files) → Cloudflare+Render auto-deploy → verify health stage5/version0.6.0, ready, privacy, apple-touch-icon content-type, headers, dashboard/inbox. Set Render TRUST_PROXY=1. Migration 009/010/011 auto-apply boot.
- Karuna decisions: INR billing by 31 Dec 2026, Meta icon/privacy/category/webhook, GST in wallet debit?, verify Meta rates then META_RATES_VERIFIED=true, Premium campaigns personally?, AiSensy KYC/pilot route, fresh SIM.
