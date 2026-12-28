-- Wave5: team-shared saved replies + soft-delete for products.
--
-- Saved replies used to live only in one browser's localStorage; they are
-- now tenant+project scoped rows every teammate sees in the inbox.
-- Deletes are SOFT (deleted_at) across the platform because pg-sync
-- write-through upserts rows and cannot propagate a hard delete — a
-- hard-deleted row would resurrect on the next Postgres reload.

CREATE TABLE IF NOT EXISTS saved_replies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  label text NOT NULL,
  body text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_saved_replies_project
  ON saved_replies(tenant_id, project_id, sort_order, created_at)
  WHERE deleted_at IS NULL;
-- One live label per project (case-insensitive); the app layer returns a
-- clean 409, this index is the cross-process backstop.
CREATE UNIQUE INDEX IF NOT EXISTS saved_replies_project_label_unique
  ON saved_replies(project_id, lower(label))
  WHERE deleted_at IS NULL;

ALTER TABLE products ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
-- Replace the hard unique(project_id, retailer_id) from 003 with a partial
-- unique over live rows only, so a soft-deleted SKU can be re-created
-- without the re-create poisoning Postgres persists.
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_project_id_retailer_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS products_project_retailer_live_unique
  ON products(project_id, retailer_id)
  WHERE deleted_at IS NULL;
