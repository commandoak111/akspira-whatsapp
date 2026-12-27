-- Slice 1 operator inbox: unread count, human-handoff bot pause.
-- assigned_to stores the assignee email in the app layer, so it must be
-- plain text, not a uuid FK (pre-existing mismatch fixed here).
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS unread_count integer NOT NULL DEFAULT 0;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS bot_paused boolean NOT NULL DEFAULT false;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS bot_paused_by text;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS last_read_at timestamptz;
ALTER TABLE conversations DROP CONSTRAINT IF EXISTS conversations_assigned_to_fkey;
ALTER TABLE conversations ALTER COLUMN assigned_to TYPE text USING assigned_to::text;
