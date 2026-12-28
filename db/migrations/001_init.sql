-- Akspira WhatsApp (TypeScript stack) — PostgreSQL schema, Stage 1
-- Rule: every tenant-owned row carries tenant_id; every query scopes by it.
-- Idempotent (Team B pre-approval, 2026-12-29): IF NOT EXISTS throughout, so
-- re-applying the full 001-011 set is a no-op. This matters because
-- docker-compose.yml also mounts db/migrations into Postgres
-- docker-entrypoint-initdb.d (applied on first boot WITHOUT recording
-- schema_migrations rows); the API migration runner then re-applies every
-- file once to record it, and a non-idempotent 001 crashed that boot with
-- 'relation "tenants" already exists'. Caveat: IF NOT EXISTS skips a table
-- that exists with a different shape — shape drift is caught by the runner
-- checksum for files it applied, not by this file.
create extension if not exists pgcrypto;

create table if not exists tenants (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  plan text not null default 'starter' check (plan in ('starter','growth','premium')),
  created_at timestamptz not null default now()
);

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  email text not null unique,
  password_hash text not null,
  role text not null default 'agent' check (role in ('owner','admin','agent')),
  created_at timestamptz not null default now()
);
create index if not exists idx_users_tenant on users(tenant_id);

create table if not exists projects (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  name text not null,
  package text not null default 'starter' check (package in ('starter','growth','premium')),
  waba_id text,
  phone_number_id text unique,
  display_name text,
  display_phone text,
  quality text not null default 'unknown',
  messaging_limit int not null default 250,
  kyc_status text not null default 'pending',
  meta_token_encrypted text, -- Stage 2: encrypted at rest, never plaintext
  created_at timestamptz not null default now()
);
create index if not exists idx_projects_tenant on projects(tenant_id);

create table if not exists contacts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  wa_id text not null,
  name text,
  tags text[] not null default '{}',
  attributes jsonb not null default '{}',
  opted_in boolean not null default true,
  opted_out_at timestamptz,
  last_inbound_at timestamptz,
  flow_state jsonb not null default '{"step":"idle","data":{}}',
  created_at timestamptz not null default now(),
  unique (project_id, wa_id)
);
create index if not exists idx_contacts_tenant_project on contacts(tenant_id, project_id);
create index if not exists idx_contacts_tags on contacts using gin(tags);

create table if not exists conversations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  status text not null default 'open' check (status in ('open','closed')),
  assigned_to uuid references users(id),
  last_message_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_conversations_tenant on conversations(tenant_id, last_message_at desc);

create table if not exists messages (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  direction text not null check (direction in ('in','out')),
  type text not null default 'text',
  body text not null default '',
  category text not null default 'service' check (category in ('service','utility','marketing','authentication')),
  status text not null default 'sent',
  meta_message_id text unique,
  created_at timestamptz not null default now()
);
create index if not exists idx_messages_conversation on messages(conversation_id, created_at);
create index if not exists idx_messages_tenant on messages(tenant_id, created_at desc);

create table if not exists templates (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  name text not null,
  category text not null check (category in ('utility','marketing','authentication')),
  language text not null default 'en',
  body text not null,
  status text not null default 'pending' check (status in ('draft','pending','approved','rejected')),
  created_at timestamptz not null default now(),
  unique (project_id, name, language)
);
create index if not exists idx_templates_tenant on templates(tenant_id);

create table if not exists flows (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  name text not null,
  trigger_keywords text[] not null default '{}',
  definition jsonb not null default '{}',
  active boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists idx_flows_tenant on flows(tenant_id);

create table if not exists bookings (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  customer_name text not null,
  treatment text not null,
  appointment_at timestamptz not null,
  status text not null default 'confirmed' check (status in ('confirmed','cancelled','completed')),
  created_at timestamptz not null default now()
);
create index if not exists idx_bookings_tenant_time on bookings(tenant_id, appointment_at);

create table if not exists campaigns (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  template_id uuid not null references templates(id),
  name text not null,
  audience_tag text,
  status text not null default 'draft' check (status in ('draft','queued','sent','failed')),
  recipient_count int not null default 0,
  cost_paise int not null default 0,
  scheduled_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_campaigns_tenant on campaigns(tenant_id);

create table if not exists campaign_recipients (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  contact_id uuid not null references contacts(id),
  message_id uuid references messages(id),
  status text not null default 'queued',
  cost_paise int not null default 0,
  unique (campaign_id, contact_id)
);

create table if not exists wallet_ledger (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  amount_paise int not null, -- negative = debit, positive = top-up
  category text not null check (category in ('service','utility','marketing','authentication','topup','adjustment')),
  reason text not null,
  balance_after_paise int not null,
  created_at timestamptz not null default now()
);
create index if not exists idx_wallet_tenant_project on wallet_ledger(tenant_id, project_id, created_at desc);

create table if not exists audit_log (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  actor text not null,
  action text not null,
  detail text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists idx_audit_tenant on audit_log(tenant_id, created_at desc);
