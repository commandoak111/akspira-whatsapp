-- Venue-style subscription change approval: client owner requests,
-- Akspira platform root approves/rejects. Plan changes only on approval.
CREATE TABLE IF NOT EXISTS subscription_change_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  tenant_name text NOT NULL,
  current_plan text NOT NULL CHECK (current_plan IN ('starter','growth','premium')),
  requested_plan text NOT NULL CHECK (requested_plan IN ('starter','growth','premium')),
  direction text NOT NULL CHECK (direction IN ('upgrade','downgrade')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  note text,
  requested_by text NOT NULL,
  decided_by text,
  decided_at timestamptz,
  decision_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sub_change_tenant ON subscription_change_requests(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sub_change_status ON subscription_change_requests(status, created_at DESC);
