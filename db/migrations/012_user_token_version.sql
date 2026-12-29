-- QA layman 2026-12-29: access-token revocation epoch. Password reset and
-- logout bump users.token_version; the JWT carries it as `tv` and the API
-- rechecks it against the store row on every request, so a copied access
-- token stops working immediately instead of living out its 1h TTL.
-- pg-sync maps User.tokenVersion <-> token_version generically.
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version integer NOT NULL DEFAULT 0;
