-- Wave3 hardening (QA audit BUG-1 residual + BUG-8):
-- 1. waba_id gets the DB unique index phone_number_id already had, so the
--    cross-process claim race cannot create duplicate WABA ownership
--    (webhook template-status/quality routing is first-match by waba_id).
-- 2. phone_number_id uniqueness is re-asserted as an explicit partial
--    index (001 has a column UNIQUE; this documents/verifies it and
--    ignores NULL/empty unconnected projects).
-- 3. idempotency_keys gains expires_at for the TTL-bounded replay store.
--
-- Duplicate handling: if legacy duplicates exist, the EARLIEST project
-- (created_at, then id) keeps the id — that is the project webhook
-- first-match routing already delivers to — and later duplicates are
-- unlinked (set NULL) so this migration cannot fail the deploy or poison
-- persists. Unlinked projects can re-connect via embedded signup; their
-- stored token is left untouched. App-layer uniqueness (Wave2) prevents
-- new duplicates, so this is a one-time legacy cleanup.

UPDATE projects p
SET waba_id = NULL
WHERE p.waba_id IS NOT NULL AND p.waba_id <> ''
  AND EXISTS (
    SELECT 1 FROM projects earlier
    WHERE earlier.waba_id = p.waba_id
      AND (earlier.created_at, earlier.id) < (p.created_at, p.id)
  );

UPDATE projects p
SET phone_number_id = NULL
WHERE p.phone_number_id IS NOT NULL AND p.phone_number_id <> ''
  AND EXISTS (
    SELECT 1 FROM projects earlier
    WHERE earlier.phone_number_id = p.phone_number_id
      AND (earlier.created_at, earlier.id) < (p.created_at, p.id)
  );

CREATE UNIQUE INDEX IF NOT EXISTS projects_waba_id_unique
  ON projects (waba_id)
  WHERE waba_id IS NOT NULL AND waba_id <> '';

CREATE UNIQUE INDEX IF NOT EXISTS projects_phone_number_id_unique
  ON projects (phone_number_id)
  WHERE phone_number_id IS NOT NULL AND phone_number_id <> '';

ALTER TABLE idempotency_keys ADD COLUMN IF NOT EXISTS expires_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_idempotency_keys_expires_at
  ON idempotency_keys (expires_at);
-- Periodic cleanup (pg-sync does not propagate app-side deletions):
--   DELETE FROM idempotency_keys
--   WHERE COALESCE(expires_at, created_at + interval '24 hours') < now();
