# Billing + durable operations (Slice 3)

## Plan governance
- Registration always lands on **Starter trial** (TRIAL_DAYS, default 14).
  Client-supplied plan/package is ignored everywhere; project package mirrors
  the server-assigned tenant plan.
- Plans: Starter Rs.2,500 / Growth Rs.4,999 / Premium Rs.7,999 per month,
  server-priced in `PLAN_CATALOG` (src/modules/billing.service.ts).
- Upgrade/renewal: client creates a subscription order (invoice
  `AKSP-YYYY-NNNNN`), pays by UPI/bank, submits the transaction reference;
  only a **platform admin** (`PLATFORM_ADMIN_EMAILS`, the Akspira owner) can
  approve/reject, assign plans, suspend or reactivate. A tenant can never
  approve its own payment.
- Trial/period expiry lazily suspends the account; suspended/unpaid tenants
  cannot send messages or campaigns (402 `subscription_suspended`).

## Wallet
- No direct mint: `POST /wallet/topup` creates a **pending** order. Credit
  happens exactly once on platform approval or verified provider webhook
  (ledger `referenceId` = order id, duplicate-safe).
- Debits are atomic check-then-set in-process; concurrent sends cannot
  overdraw. Cross-process persists serialise via Postgres advisory lock.
- Low-balance alerts: `GET /billing/alerts`, in `GET /billing`, dashboard
  and Billing UI. Threshold `LOW_BALANCE_THRESHOLD_PAISE` (default Rs.200).

## Payment provider webhook
`POST /payments/webhook/:provider`, HMAC-SHA256 of raw body in
`x-payment-signature: sha256=<hex>` with `PAYMENT_WEBHOOK_SECRET`
(unset = endpoint disabled, 503). Payload:
`{eventId, orderId|providerOrderId|invoiceNumber, status: paid|failed, amountPaise}`.
Idempotent by provider+eventId and by order status; amount mismatch never
credits. Provider-specific payload mapping (Razorpay/Stripe/etc.) is a thin
adapter to add when a provider is chosen — no real payment integration yet.

## Quotas (per plan, enforced)
Contacts, templates, users (invite endpoint `POST /users`), projects,
campaigns/month (at send), outbound messages/month (at send + campaign
audience). Premium = unlimited. 402 `plan_quota_exceeded`.

## Meta rates — UNVERIFIED
`META_RATE_*_PAISE` env-configurable; defaults are placeholders.
`META_RATES_VERIFIED=false` surfaces a warning in API/UI/alerts. Owner must
confirm current Meta India per-message pricing before charging clients.

## Persistence hardening
- Mutating requests persist to Postgres **before** the response flushes;
  persist failure turns a would-be success into 503 `persistence_failed`
  (webhooks retry instead of believing a lost write).
- Dirty-tracking: only changed rows upsert; hashes advance only after the
  whole batch succeeds.
- Transactional batch + `pg_advisory_xact_lock` single-writer when the pool
  supports `connect()` (real pg); fake pools in tests run sequentially.
- `/ready` really checks DB (`SELECT 1`) and Redis (`PING`) when configured;
  503 with per-check detail when down.
- Backup/restore smoke: `npm run backup:smoke` (snapshot checksum +
  round-trip verify). Production backup stays pg_dump — see
  docs/backup-restore.md. Restore drill against live Postgres still pending
  staging host.

## Storage / email adapters (mock-safe)
- Media storage: `STORAGE_PROVIDER=memory|s3` (S3/R2/MinIO, SigV4, fetch
  injectable for tests). Default memory loses media on restart.
- Email: `EMAIL_PROVIDER=console|none|http|ses`. http = Resend-style JSON
  API (`EMAIL_API_KEY`, `EMAIL_FROM`); ses = Amazon SES v2 SigV4
  (`SES_*`). No real sending unless configured with real credentials.
