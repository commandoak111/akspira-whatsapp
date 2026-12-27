-- Slice 2: configurable business flow + booking/template pack.
-- Per-project settings (generic defaults in app layer; no vertical copy),
-- booking service window/cancel/reschedule fields, template pack purpose +
-- parameter labels + Meta id/rejection reason, campaign/recipient params.

CREATE TABLE IF NOT EXISTS project_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id uuid NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  business_name text NOT NULL,
  greeting text NOT NULL DEFAULT '',
  services jsonb NOT NULL DEFAULT '[]',
  location text NOT NULL DEFAULT '',
  timings_text text NOT NULL DEFAULT '',
  hours jsonb NOT NULL DEFAULT '[]',
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  booking_enabled boolean NOT NULL DEFAULT false,
  reminders_enabled boolean NOT NULL DEFAULT false,
  review_enabled boolean NOT NULL DEFAULT false,
  slot_duration_minutes integer NOT NULL DEFAULT 30,
  slot_capacity integer NOT NULL DEFAULT 1,
  human_help_keyword text NOT NULL DEFAULT 'human',
  language text NOT NULL DEFAULT 'tanglish' CHECK (language IN ('en','ta','tanglish')),
  review_link text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_project_settings_tenant ON project_settings(tenant_id);

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS service_name text;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS ends_at timestamptz;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS rescheduled_at timestamptz;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS previous_appointment_at timestamptz;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS updated_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_bookings_project_time ON bookings(project_id, appointment_at);

ALTER TABLE templates ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'custom';
ALTER TABLE templates ADD COLUMN IF NOT EXISTS param_labels jsonb NOT NULL DEFAULT '[]';
ALTER TABLE templates ADD COLUMN IF NOT EXISTS meta_template_id text;
ALTER TABLE templates ADD COLUMN IF NOT EXISTS rejection_reason text;
ALTER TABLE templates ADD COLUMN IF NOT EXISTS updated_at timestamptz;

ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS params jsonb NOT NULL DEFAULT '[]';
-- App has used scheduled/queued/sending/paused/cancelled since Stage 2;
-- widen the original check constraint to match.
ALTER TABLE campaigns DROP CONSTRAINT IF EXISTS campaigns_status_check;
ALTER TABLE campaigns ADD CONSTRAINT campaigns_status_check
  CHECK (status IN ('draft','scheduled','queued','sending','paused','cancelled','sent','failed'));

ALTER TABLE campaign_recipients ADD COLUMN IF NOT EXISTS params jsonb NOT NULL DEFAULT '[]';
ALTER TABLE campaign_recipients ADD COLUMN IF NOT EXISTS error text;
ALTER TABLE campaign_recipients ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE campaign_recipients ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
