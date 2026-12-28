-- Wave4 (BUG-QA1): catalog_id gets the same DB unique index waba_id /
-- phone_number_id got in 009, so the cross-process claim race cannot
-- create duplicate catalogue ownership. App-layer uniqueness
-- (assertMetaIdsAvailable) gives the clean 409; this index is the
-- backstop that also stops a duplicate poisoning Postgres persists.
--
-- Duplicate handling mirrors 009: if legacy duplicates exist, the
-- EARLIEST project (created_at, then id) keeps the catalog_id and later
-- duplicates are unlinked (set NULL) so this migration cannot fail the
-- deploy. Unlinked projects can re-connect their own catalogue in
-- Settings; no other project field is touched.

UPDATE projects p
SET catalog_id = NULL
WHERE p.catalog_id IS NOT NULL AND p.catalog_id <> ''
  AND EXISTS (
    SELECT 1 FROM projects earlier
    WHERE earlier.catalog_id = p.catalog_id
      AND (earlier.created_at, earlier.id) < (p.created_at, p.id)
  );

CREATE UNIQUE INDEX IF NOT EXISTS projects_catalog_id_unique
  ON projects (catalog_id)
  WHERE catalog_id IS NOT NULL AND catalog_id <> '';
