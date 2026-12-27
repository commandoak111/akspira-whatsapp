# Akspira WhatsApp — Free Staging Without a Domain (prepared, NOT deployed)

Prepared 2026-12-28 after Karuna approved final-product work and said no
domain investment now. No signup, payment, secret entry, or deploy was done
for this document. Free-tier figures were checked against official provider
pages on 2026-12-28; re-check at signup because free tiers change.

## Recommended free stack

| Piece | Service | Public URL / region | Why |
|---|---|---|---|
| Web UI | Cloudflare Pages Free | `https://akspira-whatsapp.pages.dev` (name subject to availability) | Static React/Vite build, HTTPS included, no card for Pages free use |
| API + worker | Render Free web service, Docker | `https://akspira-whatsapp-api.onrender.com` (name subject to availability), Singapore | Stable HTTPS webhook URL without a domain; existing API process also registers BullMQ reminder/review/campaign handlers in-process, so no separate paid Render background worker is needed for staging |
| Postgres | Neon Free | AWS Asia Pacific (Singapore), `ap-southeast-1` | Persistent staging data; avoids Render Free Postgres 30-day expiry |
| Redis / BullMQ | Upstash Redis Free | Singapore `ap-southeast-1` if offered at creation; otherwise nearest Asia region | TLS `rediss://` URL works with ioredis/BullMQ |
| HTTPS webhook | Render `onrender.com` URL | `https://<api-service>.onrender.com/webhook` | Publicly trusted certificate; Meta does not need Karuna to own the domain for a staging callback |

This is a **staging/pilot-proof stack, not production**. The main compromise
is Render Free spin-down: after 15 minutes without inbound traffic the API
sleeps and the next request takes about a minute to wake it. That can delay
the first WhatsApp webhook/reply and can delay reminder/campaign jobs until
the service wakes. Do not promise paying clients production reliability on
this tier.

## Official free-tier limits checked

### Cloudflare Pages Free
- 500 builds/month, 1 concurrent build, 20-minute build timeout.
- 20,000 files/site, 25 MiB maximum single file, 100 projects/account.
- Static asset requests are not the constraint for this UI.
- Source: https://developers.cloudflare.com:2083/pages/platform/limits/index.md

### Render Free web service
- 750 free instance hours per workspace/month; one service kept awake all
  month uses about 720–744 hours, leaving almost no room for a second free
  web service.
- Spins down after 15 minutes without inbound traffic; wake-up is about one
  minute and local filesystem changes are lost.
- Render explicitly says free instances are not for production.
- Singapore is an available Render region.
- Sources: https://render.com/docs/free and https://render.com/docs/regions

### Neon Free Postgres
- No time limit and no credit card required on the Free plan.
- Per project: 1 GB Postgres storage, 100 CU-hours/month, autoscale up to
  2 CU, 5 GB public network transfer/month, 10 branches.
- Compute scales to zero after 5 minutes idle and wakes on the next query.
- Hitting CU-hour or transfer limits suspends compute until the next period
  or upgrade; exceeding storage blocks storage-growing writes.
- Source: https://neon.com/faqs/free-plan-limits-and-quotas

### Upstash Redis Free
- $0/month, no credit card required to start, 1 database.
- 250 MB data, 500K commands/month, 10 GB monthly bandwidth,
  10,000 commands/second maximum.
- TLS is mandatory: copy the TCP `rediss://` connection string, not
  `redis://`.
- BullMQ polling/heartbeats consume commands even when jobs are sparse;
  monitor command usage during the first week. If 500K/month is too small,
  the first paid step is Upstash pay-as-you-go or a fixed plan, or move Redis
  onto the paid host/VPS later.
- Sources: https://upstash.com/pricing/redis and
  https://upstash.com/docs/redis/overall/billing

## Alternatives evaluated, not recommended first

| Option | Verdict |
|---|---|
| Oracle Cloud Always Free VM | Best always-on free compute on paper (Ampere A1 equivalent 2 OCPU/12 GB, 200 GB storage), and the existing Docker Compose staging package could run there. Not first choice now: signup/card verification, home-region capacity, idle reclamation risk, Linux/firewall/HTTPS operations, and no owned domain means using a third-party wildcard hostname or tunnel for a trusted certificate. Keep as fallback if Render sleep breaks webhook proof. |
| Azure Container Apps Consumption | Monthly free grant: 180,000 vCPU-seconds, 360,000 GiB-seconds, 2M requests/subscription. Good India-region production path later, but needs Azure subscription/billing setup and more moving pieces than Render for first staging. Source: https://learn.microsoft.com/en-us/azure/container-apps/billing |
| Google Cloud Run | Free tier exists, but requires a billing account/card and always-on worker behaviour is not the natural fit; request-based free allowance is not a 24/7 worker. |
| Koyeb free | One free web service only, scales to zero, no free worker service; not enough for API + worker separation and new-account terms have changed. |
| Render Free Postgres / Key Value | Avoid for staging data: free Postgres expires after 30 days. Neon + Upstash are safer free persistence. |

## Exact signup steps Karuna must do herself

Do these in order. Use the same business email everywhere. Do not send
passwords, OTPs, connection strings, or Meta secrets in chat.

### 1. Neon — Postgres
1. Sign up for Neon Free.
2. Create project `akspira-whatsapp-staging`.
3. Region: AWS Asia Pacific (Singapore) `ap-southeast-1`.
4. Open **Connect**, enable connection pooling, copy the pooled
   `postgresql://...-pooler...sslmode=require...` string.
5. Keep it ready to paste only into Render environment variables as
   `DATABASE_URL`. If node-postgres warns about `sslmode=require`, changing
   it to `sslmode=verify-full` is acceptable for Neon.

### 2. Upstash — Redis
1. Sign up for Upstash Free; do not add a card unless Karuna later approves
   paid usage.
2. Create one Redis database `akspira-whatsapp-staging`.
3. Region: Singapore `ap-southeast-1` if offered; otherwise nearest Asia
   region offered in the console.
4. Open **Connect → TCP** and copy the `rediss://default:...` URL.
5. Keep it ready to paste only into Render as `REDIS_URL`.

### 3. Render — API + in-process worker
1. Sign up for Render and connect GitHub repo
   `commandoak111/akspira-whatsapp`.
2. **New → Web Service**, branch `main`, region **Singapore**.
3. Runtime: **Docker**.
4. Dockerfile path: `./Dockerfile.api`; Docker context: `.` (repo root).
5. Instance type: **Free**.
6. Health check path: `/health`.
7. Do not set a start command; `Dockerfile.api` already runs
   `node src/main.ts`. Render injects `PORT`; the app reads `PORT`.
8. Add the environment variables below before first deploy, or deploy once,
   add them, then redeploy. Production boot guard will refuse unsafe config.
9. Copy the final `https://<service>.onrender.com` URL. This becomes
   `PUBLIC_BASE_URL` and the Meta webhook base.

Important: do **not** create a separate Render background worker on the free
path. `src/app.ts` registers BullMQ processors in the API process, so the
single free web service consumes reminder/review/campaign jobs while awake.
A separate worker is a paid/production step.

### 4. Cloudflare Pages — web UI
1. Sign up/log in to Cloudflare; no domain purchase needed.
2. **Workers & Pages → Create → Pages → Connect to Git**.
3. Repository: `commandoak111/akspira-whatsapp`, production branch `main`.
4. Root directory: `web`.
5. Framework preset: React (Vite) or none.
6. Build command: `npm run build`.
7. Build output directory: `dist`.
8. Environment variables for Production:
   - `VITE_API_BASE=https://<service>.onrender.com`
   - `NODE_VERSION=22`
9. Deploy and copy the `https://<project>.pages.dev` URL.
10. Go back to Render and set `CORS_ORIGINS` to that exact Pages origin,
    then redeploy/restart the API.

Order note: Render needs `CORS_ORIGINS` and `PUBLIC_BASE_URL` to pass the
production boot guard, while Pages needs the Render URL. Practical sequence:
create Render service to reserve its URL, create Pages with that API URL,
then finish Render env vars with the Pages origin and redeploy Render.

### 5. Meta — webhook after API is awake
1. Wake/check API first:
   `curl -s https://<service>.onrender.com/health`
   `curl -s https://<service>.onrender.com/ready`
   Expect `/ready` to report Postgres + Redis/BullMQ checks OK.
2. In Meta App Dashboard → WhatsApp → Configuration, set callback URL:
   `https://<service>.onrender.com/webhook`
3. Verify token must exactly match Render `WEBHOOK_VERIFY_TOKEN`.
4. Subscribe to the `messages` webhook field.
5. Privacy/terms URLs for review can use:
   `https://<service>.onrender.com/privacy` and
   `https://<service>.onrender.com/terms` after confirming those routes and
   support contact text are final enough for review.

## Render environment variables

Set these in Render only. Generate random secrets locally/host-side with
`openssl rand -hex 32`; never commit or chat them.

```text
NODE_ENV=production
SEED_DEMO=false
DEV_MODE=false
ALLOW_FLOW_SIMULATE=false
DATABASE_URL=<Neon pooled postgresql://...>
REDIS_URL=<Upstash rediss://...>
PUBLIC_BASE_URL=https://<service>.onrender.com
CORS_ORIGINS=https://<project>.pages.dev
JWT_SECRET=<random >=32 chars>
WEBHOOK_VERIFY_TOKEN=<random >=16 chars>
TOKEN_ENCRYPTION_KEY=<random >=16 chars>
META_APP_SECRET=<from Meta app, entered by Karuna>
META_APP_ID=<Meta app id>
META_EMBEDDED_SIGNUP_CONFIG_ID=<Meta embedded signup config id>
PLATFORM_ADMIN_EMAILS=<Karuna owner email>
EMAIL_PROVIDER=none
STORAGE_PROVIDER=memory
META_RATES_VERIFIED=false
```

Optional/later:
```text
META_ACCESS_TOKEN=<only if using env-token fallback; project tokens preferred>
META_GRAPH_VERSION=v21.0
BROADCAST_RATE_PER_MINUTE=60
TRIAL_DAYS=14
LOW_BALANCE_THRESHOLD_PAISE=20000
PAYMENT_WEBHOOK_SECRET=<only when payment provider is chosen>
EMAIL_PROVIDER=http|ses plus provider keys when password-reset email is wired
STORAGE_PROVIDER=s3 plus S3/R2 keys when media persistence is wired
META_RATE_*_PAISE and META_RATES_VERIFIED=true only after official rate check
```

Do not set `API_DOMAIN`, `APP_DOMAIN`, or `POSTGRES_PASSWORD` on Render;
those belong to the Docker Compose/VPS path.

## Deploy and smoke commands

Local verification before pushing deploy changes:
```bash
cd ~/workspace/akspira-whatsapp-ts
npm test
npm run typecheck
cd web && npm run build
```

After Render + Pages deploy:
```bash
curl -s https://<service>.onrender.com/health
curl -s https://<service>.onrender.com/ready
curl -I https://<project>.pages.dev
```

Manual smoke, own numbers only:
1. Register tenant on Pages UI; confirm no demo seed data.
2. Create/configure project and business settings.
3. Complete embedded signup/test-number setup after Meta verification allows.
4. Verify Meta webhook GET handshake succeeds.
5. Send “hi” from own WhatsApp; confirm reply, inbox thread, contact creation.
6. Book appointment; confirm confirmation/reminder/review job creation.
7. Send STOP; confirm opt-out and bot silence; send START; confirm re-opt-in.
8. Campaign preview + test-send to own number only.
9. Restart/redeploy Render; confirm data survives in Neon and queued jobs in
   Upstash are still visible/processable after wake.
10. Check Neon storage/CU-hours, Upstash commands, Render instance hours.

## Limits and risks to tell Karuna plainly

- **Sleep delay:** Render Free sleeps after 15 idle minutes; first webhook or
  user request can wait about a minute. Meta may retry webhooks; code dedupe
  must be proven in live smoke.
- **Delayed jobs:** reminders/reviews/campaigns only process while the API
  process is awake. A job due during sleep runs after wake, so timing is not
  production-grade.
- **One free service budget:** keeping the API awake with pings consumes
  nearly all 750 monthly free instance hours. Do not add another free Render
  web service in the same workspace.
- **Upstash command burn:** BullMQ workers can consume the 500K monthly
  commands faster than expected. Monitor daily in week one.
- **Neon suspension:** exceeding 100 CU-hours or 5 GB transfer suspends DB
  compute until next period/upgrade; 1 GB storage is staging-sized.
- **No production SLA/support:** free tiers can change, throttle, or suspend
  for abuse/limit reasons. No paying-client promise on this stack.
- **Trust/domain:** `pages.dev` + `onrender.com` are fine for staging proof,
  weaker for client trust, Meta Tech Provider/app review, business email,
  and long-term webhook stability.
- **Media/email:** memory storage and `EMAIL_PROVIDER=none` are staging-only;
  wire R2/S3 and a real email provider before client onboarding.
- **Data region:** Singapore staging is close to Tamil Nadu users, but client
  data residency/privacy terms must be stated before pilot data is collected.

## Migration to paid/domain later

Trigger: first paying client advance, Meta approval plus successful pilot, or
Render sleep/Upstash limits hurting replies.

1. Buy domain in Karuna's name; create `app.<domain>` and `api.<domain>`.
2. Move web to Cloudflare Pages custom domain `app.<domain>`; update
   `VITE_API_BASE=https://api.<domain>` and rebuild.
3. Move API/worker to paid always-on host: Render paid web + worker, Azure
   Container Apps India, or single VPS with `docker-compose.staging.yml`
   adapted for production. Split worker into `node src/worker.ts` then.
4. Keep Neon/Upstash initially if limits allow; upgrade Neon Launch and
   Upstash pay-as-you-go/fixed when usage requires. Export Postgres before any
   provider change and test restore.
5. Update Render/host env: `PUBLIC_BASE_URL=https://api.<domain>`,
   `CORS_ORIGINS=https://app.<domain>`.
6. Update Meta webhook callback to `https://api.<domain>/webhook`; re-verify
   token and `messages` subscription.
7. Add business email, privacy/terms/support pages on owned domain, R2/S3
   media, email provider, backups, uptime alerts, and log retention.
8. Only then call it production-ready for paying clients.

## Exact next actions

1. Karuna creates Neon Free project in Singapore and copies pooled
   `DATABASE_URL` into Render later; do not paste it in chat.
2. Karuna creates Upstash Free Redis and copies TCP `rediss://` URL into
   Render later; do not paste it in chat.
3. Karuna creates Render Free Docker web service in Singapore from GitHub,
   Dockerfile `./Dockerfile.api`, health `/health`, and enters env vars.
4. Karuna creates Cloudflare Pages project from GitHub, root `web`, build
   `npm run build`, output `dist`, `VITE_API_BASE` set to Render URL.
5. Muse verifies `/health`, `/ready`, Pages UI, CORS, registration, and then
   Meta webhook smoke after Meta verification/embedded-signup values exist.

## Upgrade triggers (free → paid, decide on evidence not vibes)

| Signal | Threshold | Move |
|---|---|---|
| First paying pilot client signs/pays advance | any | Paid always-on API+worker + owned domain before go-live promise |
| Webhook/first-reply delay complaints | sleep wake (~1 min) hits real customers | Render paid instance (no spin-down) or VPS compose path |
| Upstash commands | >~350K/month trending to 500K cap | Upstash pay-as-you-go/fixed, or Redis on paid host |
| Neon usage | CU-hours >~70/100, storage >~700 MB, or transfer >~3.5 GB/month | Neon Launch; enable backups/PITR |
| Render hours | near 750/month (second service, keep-alive pings) | Paid instance; split worker `node src/worker.ts` |
| Media/email needed by client | real media persistence or password-reset email | R2/S3 (`STORAGE_PROVIDER=s3`) + email provider + sender domain |
| Meta review/trust friction | reviewer/client questions `pages.dev`/`onrender.com` | Owned domain `app.`/`api.` + business email |

Full env table: `docs/env-checklist.md`. Post-deploy checks + rollback:
`docs/smoke-test-and-rollback.md`. Meta gates:
`docs/meta-app-review-checklist.md`. Client onboarding:
`docs/pilot-client-onboarding.md`.
