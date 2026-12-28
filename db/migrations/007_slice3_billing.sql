-- Slice 3: billing + durable operations.
-- Server-controlled plan/subscription state on tenants, manual/provider
-- payment orders (invoices), payment webhook idempotency ledger,
-- wallet ledger order reference.

ALTER TABLE tenants ADD COLUMN IF NOT EXISTS subscription_status text NOT NULL DEFAULT 'trial'
  CHECK (subscription_status IN ('trial','active','suspended'));
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS current_period_ends_at timestamptz;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS plan_assigned_by text;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS plan_assigned_at timestamptz;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS suspended_reason text;
-- Pre-billing tenants keep working: backfill as active (new registrations
-- are set to trial by the app layer, always with trial_ends_at set). The
-- subscription_status='trial' guard (Team B, 2026-12-29) makes a re-apply
-- safe: without it, re-running this file would flip a later-suspended
-- pre-billing tenant (plan_assigned_by/trial_ends_at still NULL) back to
-- active.
UPDATE tenants SET subscription_status = 'active'
  WHERE subscription_status = 'trial'
    AND plan_assigned_by IS NULL AND trial_ends_at IS NULL;

CREATE TABLE IF NOT EXISTS billing_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id uuid REFERENCES projects(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('subscription','wallet_topup')),
  plan text CHECK (plan IN ('starter','growth','premium')),
  amount_paise integer NOT NULL CHECK (amount_paise > 0),
  currency text NOT NULL DEFAULT 'INR',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','rejected','failed')),
  method text NOT NULL DEFAULT 'manual' CHECK (method IN ('manual','provider')),
  invoice_number text NOT NULL UNIQUE,
  reference text,
  provider text,
  provider_order_id text,
  period_days integer NOT NULL DEFAULT 30,
  created_by text NOT NULL,
  approved_by text,
  approved_at timestamptz,
  rejected_by text,
  rejection_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_billing_orders_tenant ON billing_orders(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_billing_orders_provider_order ON billing_orders(provider_order_id);

CREATE TABLE IF NOT EXISTS payment_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  event_id text NOT NULL,
  order_id uuid REFERENCES billing_orders(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT '',
  payload_hash text NOT NULL,
  result text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, event_id)
);

ALTER TABLE wallet_ledger ADD COLUMN IF NOT EXISTS reference_id text;
CREATE INDEX IF NOT EXISTS idx_wallet_ledger_reference ON wallet_ledger(reference_id);
