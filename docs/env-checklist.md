# Env checklist — every variable the code reads (verified 2026-12-28)

Verified by grep: `src/config.ts` (`loadConfig` + `productionConfigProblems`
boot guard), `src/core/logger.ts`, `src/main.ts`/`worker.ts`/`migrate.ts`,
`web/src/api.ts`. **Wave3 (v0.6.0) vars included.** `.env.example` carries placeholders for all of them.
No real secret ever goes in git, chat, or this doc — host secret store only.

Legend: **Req-prod** = production boot guard refuses to start without it
(`NODE_ENV=production`). Secret = never expose/commit. Public = safe in UI.

## Core / boot

| Var | Req? | Secret? | Example format | If missing/wrong |
|---|---|---|---|---|
| `NODE_ENV` | Req-prod (`production`) | no | `production` | Dev defaults allowed, demo endpoints on — never for clients |
| `PORT` | optional (Render injects) | no | `4174` | Defaults 4174; wrong value = health check fails |
| `SEED_DEMO` | Req-prod = `false` | no | `false` | Guard refuses boot; if seeded, demo data pollutes client tenant |
| `DEV_MODE` | Req-prod ≠ `true` | no | `false` | Guard refuses; dev mode leaks password-reset tokens |
| `ALLOW_FLOW_SIMULATE` | optional | no | `false` | Ignored in production (endpoint 404s); dev-only simulator |
| `LOG_LEVEL` | optional | no | `info` (`debug\|info\|warn\|error`) | Defaults `info` |
| `PUBLIC_BASE_URL` | Req-prod, `https://` | public | `https://129.203.25.100.sslip.io` (Oracle API) | Guard refuses; webhook/onboarding URLs wrong |
| `CORS_ORIGINS` | Req-prod | public | `https://<proj>.pages.dev` (comma list) | Guard refuses; empty = allow-any (dev only); wrong origin = browser blocks UI calls |
| `MAX_BODY_BYTES` | optional | no | `1000000` | Default 1 MB JSON cap (clamped ≤16 MB); larger bodies → 413 |
| `MEDIA_MAX_BODY_BYTES` | optional | no | `25165824` (24 MiB) | Route-specific cap for media upload routes only (base64 JSON, ~18 MB decoded); WhatsApp per-kind limits still apply |
| `RATE_LIMIT_PER_MINUTE` | optional | no | `3000` | General API limit per IP and per authenticated user; `0`=disabled (load tests only — production boot guard refuses `0`) |
| `AUTH_RATE_LIMIT_PER_MINUTE` | optional | no | `120` | Stricter per-IP limit for `/auth/*` POSTs; `0`=disabled (guard refuses in production) |
| `TRUST_PROXY` | set behind a proxy | no | `1` Render only; `2` Cloudflare+Render; `true`=1 | Trusted proxy hops for client-IP (rate limits/login lock). Unset = socket IP only, `X-Forwarded-For` ignored. Wrong hop count = users share a proxy bucket or spoofable prefix is trusted — set it to match the real chain |
| `IDEMPOTENCY_TTL_HOURS` | optional | no | `24` | Idempotency-Key replay window; expired keys re-execute |
| `IDEMPOTENCY_MAX_RECORDS` | optional | no | `10000` | Stored idempotency-record bound (oldest evicted; also 32 MB stored-response budget) |
| `WEBHOOK_MAX_EVENT_AGE_SECONDS` | optional | no | `604800` (7d; `0`=off) | Old webhook replays ignored beyond window |

## Secrets (generate: `openssl rand -hex 32`, store in password manager)

| Var | Req? | Example | If missing/wrong |
|---|---|---|---|
| `JWT_SECRET` | Req-prod ≥32 chars | 64 hex chars | Guard refuses; changing it logs everyone out |
| `WEBHOOK_VERIFY_TOKEN` | Req-prod ≥16 | random string | Guard refuses; must match Meta dashboard exactly or webhook verify fails |
| `META_APP_SECRET` | Req-prod ≥16 | from Meta app dashboard | Guard refuses; wrong = webhook HMAC signature check rejects real Meta events |
| `TOKEN_ENCRYPTION_KEY` | Req-prod ≥16 | random ≥16 chars | Guard refuses; **losing/changing it = stored client Meta tokens undecryptable, clients must re-run embedded signup** |
| `PAYMENT_WEBHOOK_SECRET` | optional | provider HMAC secret | Unset = payment webhook endpoint disabled (503); manual approval still works |

## Data stores

| Var | Req? | Secret? | Example | If missing/wrong |
|---|---|---|---|---|
| `DATABASE_URL` | Req-prod | **secret** | Neon pooled `postgresql://…-pooler…?sslmode=require` | Guard refuses in prod; dev falls back to in-memory (data lost on restart). Wrong = `/ready` 503 |
| `REDIS_URL` | Req-prod | **secret** | Upstash `rediss://default:…@…:6379` (TLS, not `redis://`) | Guard refuses in prod; no BullMQ jobs (reminders/campaigns) without it |

## Meta / WhatsApp

| Var | Req? | Secret? | Example | If missing/wrong |
|---|---|---|---|---|
| `META_APP_ID` | Req-prod | public ID | numeric app id | Guard refuses; embedded signup cannot start |
| `META_EMBEDDED_SIGNUP_CONFIG_ID` | Req-prod | public ID | config id from Meta | Guard refuses; client onboarding flow unavailable |
| `META_ACCESS_TOKEN` | optional fallback | **secret** | system-user token | Unset = mock send (safe default) unless per-project token from embedded signup; per-project preferred. Only usable for `META_PLATFORM_PHONE_NUMBER_ID` (below) — never for a tenant-typed number |
| `META_PLATFORM_PHONE_NUMBER_ID` | required if `META_ACCESS_TOKEN` set | public ID | platform-owned number id | Binds the env token to exactly that number; production guard refuses an unbound env token |
| `META_PLATFORM_WABA_ID` | optional | public ID | platform WABA id | When set, env-token use also requires the project WABA to match |
| `META_GRAPH_VERSION` | optional | no | `v25.0` | Default v25.0 (v21.0 retired 21 Jan 2027) |
| `META_API_BASE_URL` | optional | no | `https://graph.facebook.com` | Default Meta Graph; only change for tests/proxy |
| `BROADCAST_RATE_PER_MINUTE` | optional | no | `60` | Default 60/tenant/min campaign pacing |

## Billing

| Var | Req? | Example | If missing/wrong |
|---|---|---|---|
| `PLATFORM_OWNER_CLAIM_CODE` | One-time | long random secret in server `.env` | Set before first owner registration, remove + restart after root exists; unset = owner email cannot register (fail-closed) |
| `APP_BASE_URL` | Optional | `https://akspira-whatsapp.pages.dev` | UI origin for reset/invite links; defaults to first `CORS_ORIGINS` |
| `PLATFORM_ADMIN_EMAILS` | Req-prod | `owner@example.in` (comma list) | Guard refuses; nobody can approve payments/assign plans/suspend |
| `TRIAL_DAYS` | optional | `14` | Default 14 |
| `LOW_BALANCE_THRESHOLD_PAISE` | optional | `20000` (=₹200) | Default ₹200 low-balance alert |
| `META_RATE_<CAT>_MILLI_PAISE` | optional | marketing `86310`, others `11500` | Canonical ex-GST rates in milli-paise (86.31p / 11.5p researched, NOT verified); wallet debits whole-paise rounded (86p / 12p). `<CAT>` = SERVICE/UTILITY/MARKETING/AUTHENTICATION |
| `META_RATE_<CAT>_PAISE` | optional (legacy) | — | Whole-paise override, used only when the milli-paise var is unset |
| `META_GST_RATE_PERCENT` | optional | `18` | GST % on top of ex-GST rates; used by invoice breakup and (in `wallet` GST mode) wallet debit |
| `BILLING_GST_MODE` | optional | `invoice_only` (default, safe) \| `wallet` | `invoice_only`: wallet debit ex-GST, GST only on invoice breakup. `wallet`: debit rate+GST per message (preview == debit). Invalid value = guard refuses + falls back to `invoice_only`. Owner/CA confirm before `wallet` |
| `INVOICE_SELLER_NAME` | optional | `Akspira` | Seller name on invoice document data |
| `INVOICE_SELLER_GSTIN` | optional | 15-char GSTIN | Unset = orders are proforma/receipt, **not** a GST tax invoice. Malformed value = guard refuses |
| `INVOICE_SELLER_STATE_CODE` | optional | `33` (TN) | Seller state code shown on invoice |
| `INVOICE_GST_SPLIT` | optional | `undetermined` (default) \| `cgst_sgst` \| `igst` | `undetermined` = CGST/SGST/IGST fields null (place of supply not captured). Set only after CA confirmation |
| `META_FREE_SERVICE_PER_MONTH` | optional | `1000` | Free service replies per project per IST calendar month |
| `META_RATES_VERIFIED` | optional | `false` → `true` only after owner checks official Meta rates | `false` shows unverified-rates warning in API/UI; **do not bill clients on unverified rates** |

## Email (password reset) — pick one provider

| Var | Req? | Secret? | Example | If missing/wrong |
|---|---|---|---|---|
| `EMAIL_PROVIDER` | optional | no | `none` staging; `http`/`resend`/`ses`/`smtp` live; `console` dev mock | Invalid/incomplete live config = guard refuses. `none`/`console` = no real reset/invite email reaches users |
| `EMAIL_FROM` | if provider live | no | `support@<domain>` | Sends fail / land in spam without verified sender domain (SPF/DKIM) |
| `EMAIL_API_KEY` | if `http` | **secret** | Resend-style API key | Reset email send fails |
| `EMAIL_API_BASE_URL` | optional | no | provider base URL | Provider default used |
| `SES_REGION` | if `ses` | no | `ap-south-1` | Falls back to `S3_REGION`, then ap-south-1 |
| `SES_ACCESS_KEY_ID` | if `ses` | **secret** | AWS access key id | SES send fails |
| `SES_SECRET_ACCESS_KEY` | if `ses` | **secret** | AWS secret | SES send fails |
| `SMTP_HOST` | if `smtp` | no | `smtp.<provider>` | Guard refuses `smtp` without host + `EMAIL_FROM` |
| `SMTP_PORT` | optional | no | `587` STARTTLS, `465` implicit TLS | Defaults 587 (465 if `SMTP_SECURE=true`) |
| `SMTP_SECURE` | optional | no | `true` = implicit TLS | Default false (STARTTLS upgrade) |
| `SMTP_USER` / `SMTP_PASS` | together or neither | **secret** (pass) | provider credentials | Guard refuses one-without-other; neither = unauthenticated relay |
| `SMTP_STARTTLS` | optional | no | `required` (default) \| `auto` \| `off` | `required` fails the send if server doesn't offer STARTTLS |
| `SMTP_ALLOW_INSECURE_AUTH` | optional | no | `false` | Credentials refused over plaintext unless `true` (local relay only) |
| `SMTP_TIMEOUT_MS` | optional | no | `15000` | Per-reply SMTP timeout |

## Media storage — pick one

| Var | Req? | Secret? | Example | If missing/wrong |
|---|---|---|---|---|
| `STORAGE_PROVIDER` | optional | no | `memory` staging; `s3`/`r2` live | `memory` = media lost on every restart/sleep. `r2` requires `S3_ENDPOINT`; invalid value = guard refuses |
| `S3_BUCKET` | if `s3` | no | bucket name | Guard refuses `s3` without bucket+keys |
| `S3_REGION` | optional | no | `ap-south-1`; R2 `auto` | Default ap-south-1, or `auto` when `S3_ENDPOINT` is an R2 endpoint and region unset (R2 SigV4 requires `auto`) |
| `S3_ENDPOINT` | optional (R2/MinIO) | no | `https://<acct>.r2.cloudflarestorage.com` | Unset = AWS S3 endpoint |
| `S3_ACCESS_KEY_ID` | if `s3` | **secret** | access key id | Guard refuses / uploads fail |
| `S3_SECRET_ACCESS_KEY` | if `s3`/`r2` | **secret** | secret key | Guard refuses / uploads fail |
| `S3_SESSION_TOKEN` | optional | **secret** | STS/R2 temporary token | Sent as signed `x-amz-security-token`; unset for long-lived keys |

## Web build (Cloudflare Pages, build-time — baked into JS bundle)

| Var | Req? | Secret? | Example | If missing/wrong |
|---|---|---|---|---|
| `VITE_API_BASE` | Req for Pages | **public** (visible in bundle — never put a secret here) | `https://129.203.25.100.sslip.io` (Oracle API) | UI calls localhost/wrong API; changing it needs a Pages rebuild |
| `NODE_VERSION` | Pages build setting | no | `22` | Build may use older Node and fail |

## Compose/VPS path only (do NOT set on Render/Pages)

| Var | Used by | Example | If missing |
|---|---|---|---|
| `API_DOMAIN` | `docker-compose.staging.yml` + Caddyfile | `api.akspira.in` | Compose refuses (`:?` guard); no HTTPS cert |
| `APP_DOMAIN` | compose + Caddyfile | `app.akspira.in` | Compose refuses |
| `POSTGRES_PASSWORD` | compose Postgres | long random | Compose refuses; also embedded in derived `DATABASE_URL` |

## Per-service placement (free staging)

- **Render (API+worker):** everything above except web-build and compose-only.
  Source of values: Neon → `DATABASE_URL`; Upstash → `REDIS_URL`;
  Meta dashboard → `META_APP_ID/SECRET/EMBEDDED_SIGNUP_CONFIG_ID`;
  Karuna generates `JWT_SECRET/WEBHOOK_VERIFY_TOKEN/TOKEN_ENCRYPTION_KEY`;
  URLs known only after Render+Pages services exist (see
  `free-staging-no-domain.md` order note).
- **Cloudflare Pages:** `VITE_API_BASE`, `NODE_VERSION` only. Nothing secret.
- **Neon / Upstash:** no app env; they *produce* the two connection strings.
