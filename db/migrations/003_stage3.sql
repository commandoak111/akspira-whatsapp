-- Akspira WhatsApp Stage 3: embedded-signup onboarding, catalogue products, media messages.
-- Applied by migration runner after 001 + 002 (tracked in schema_migrations).

alter table projects add column if not exists onboarding_status text not null default 'not_started'
  check (onboarding_status in ('not_started','token_exchanged','waba_linked','number_registered','webhook_subscribed','complete','failed'));
alter table projects add column if not exists catalog_id text;
alter table projects add column if not exists onboarded_at timestamptz;

alter table messages add column if not exists media_id text;
alter table messages add column if not exists media_url text;
alter table messages add column if not exists media_mime_type text;
create index if not exists idx_messages_media on messages(media_id) where media_id is not null;

create table if not exists products (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  retailer_id text not null,
  name text not null,
  description text not null default '',
  price_paise int not null default 0 check (price_paise >= 0),
  currency text not null default 'INR',
  image_url text,
  availability text not null default 'in stock' check (availability in ('in stock','out of stock')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, retailer_id)
);
create index if not exists idx_products_tenant_project on products(tenant_id, project_id);
