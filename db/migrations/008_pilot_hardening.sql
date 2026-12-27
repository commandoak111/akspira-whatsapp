-- Pilot hardening: teammate invites + failed-message retry metadata.
CREATE TABLE IF NOT EXISTS user_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  email text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin','agent')),
  token_hash text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','revoked','expired')),
  invited_by text NOT NULL,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  accepted_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_user_invites_tenant ON user_invites(tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_invites_email ON user_invites(email);

ALTER TABLE messages ADD COLUMN IF NOT EXISTS template_id uuid REFERENCES templates(id) ON DELETE SET NULL;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS template_params jsonb;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS retry_of_id uuid REFERENCES messages(id) ON DELETE SET NULL;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS retry_count integer NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS last_retry_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_messages_failed ON messages(tenant_id, status, created_at DESC);
