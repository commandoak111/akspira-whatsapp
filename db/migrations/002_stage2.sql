-- Akspira WhatsApp Stage 2: auth tokens, campaign recipients, contact opt-in source, message errors.
-- Idempotent-ish: safe to run once via migration runner (tracked in schema_migrations).

create table if not exists refresh_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  tenant_id uuid not null references tenants(id) on delete cascade,
  family_id uuid not null,
  token_hash text not null unique, -- sha256 hex of the opaque token; plaintext never stored
  expires_at timestamptz not null,
  revoked_at timestamptz,
  replaced_by_id uuid references refresh_tokens(id),
  created_at timestamptz not null default now()
);
create index if not exists idx_refresh_user on refresh_tokens(user_id);
create index if not exists idx_refresh_family on refresh_tokens(family_id);

create table if not exists password_resets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_pwreset_user on password_resets(user_id);

alter table contacts add column if not exists opt_in_source text;
alter table messages add column if not exists error_code text;
alter table messages add column if not exists error_message text;

-- Campaign lifecycle: scheduled/sending/paused/cancelled added in Stage 2.
alter table campaigns drop constraint if exists campaigns_status_check;
alter table campaigns add constraint campaigns_status_check
  check (status in ('draft','scheduled','queued','sending','paused','cancelled','sent','failed'));

alter table campaign_recipients add column if not exists error text;
alter table campaign_recipients add column if not exists created_at timestamptz not null default now();
alter table campaign_recipients add column if not exists updated_at timestamptz not null default now();
create index if not exists idx_campaign_recipients_campaign on campaign_recipients(campaign_id, status);
create index if not exists idx_campaign_recipients_tenant on campaign_recipients(tenant_id);

create index if not exists idx_messages_tenant_category_time on messages(tenant_id, category, created_at desc);
create index if not exists idx_contacts_tenant_optout on contacts(tenant_id, opted_in);
