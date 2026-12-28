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
`META_RATE_*_MILLI_PAISE` env-configurable (legacy `META_RATE_*_PAISE`
honoured); defaults are researched placeholders.
`META_RATES_VERIFIED=false` surfaces `metaRatesVerified`/`ratesVerified`
+ warning in `GET /billing`, alerts and campaign preview. Owner must
confirm current Meta India per-message pricing before charging clients.

## GST mode + invoice breakup (Team C, 2026-12-29)
- `BILLING_GST_MODE=invoice_only` (default, safe): wallet debits the
  ex-GST whole-paise rate; GST appears only on the invoice breakup.
  `BILLING_GST_MODE=wallet`: debit = round(rate x (1+GST%)) per message;
  campaign preview/balance checks use the same debit rates, so
  preview == debit in both modes. Ledger reason states the treatment.
  Switch only after owner/CA confirms GST recovery.
- Every order API response carries `invoice`: document type
  (`proforma_invoice` unpaid, `payment_receipt` paid without GSTIN,
  `tax_invoice` only when paid + `INVOICE_SELLER_GSTIN` set), seller/buyer,
  line items, GST-inclusive breakup (`subtotalExGstPaise`,
  `gstAmountPaise`, `cgstPaise`/`sgstPaise`/`igstPaise` — null while
  `INVOICE_GST_SPLIT=undetermined`), formatted totals, honesty notes.
  Breakup always sums to the charged `amountPaise`. Buyer GSTIN/state are
  not captured yet — collect before issuing real tax invoices.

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
- Media storage: `STORAGE_PROVIDER=memory|s3|r2` (SDK-free SigV4;
  AWS virtual-hosted, R2/MinIO path-style via `S3_ENDPOINT`, R2 region
  `auto`, optional `S3_SESSION_TOKEN`, put/get/delete, fetch injectable).
  Default memory loses media on restart. `storageStatus(config)` is the
  secret-free ops surface.
- Email: `EMAIL_PROVIDER=console|none|http|resend|ses|smtp`. Mock
  default (console/none, `delivered:false`); resend = JSON API, ses =
  SES v2 SigV4, smtp = SDK-free SMTP (STARTTLS required by default,
  AUTH LOGIN, credentials refused over plaintext, header-injection
  stripping, dot-stuffing). No real sending unless env-configured.
  `emailStatus(config)` is the secret-free ops surface.
