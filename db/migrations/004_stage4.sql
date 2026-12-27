-- Stage 4: catalog sync state, idempotency keys, media assets.
ALTER TABLE products ADD COLUMN IF NOT EXISTS catalog_sync_status text;
ALTER TABLE products ADD COLUMN IF NOT EXISTS catalog_synced_at timestamptz;
ALTER TABLE products ADD COLUMN IF NOT EXISTS catalog_sync_error text;

CREATE TABLE IF NOT EXISTS idempotency_keys (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  scope text NOT NULL,
  key text NOT NULL,
  request_hash text NOT NULL,
  status integer NOT NULL,
  response_json text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idempotency_keys_tenant_scope_key
  ON idempotency_keys (tenant_id, scope, key);

CREATE TABLE IF NOT EXISTS media_assets (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  project_id text NOT NULL,
  meta_media_id text,
  direction text NOT NULL,
  mime_type text NOT NULL,
  filename text,
  size_bytes integer NOT NULL,
  sha256 text,
  storage_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS media_assets_tenant_project ON media_assets (tenant_id, project_id);
