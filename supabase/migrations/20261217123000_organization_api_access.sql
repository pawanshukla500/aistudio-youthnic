-- Organization API keys and short-lived sessions for the public catalog API
-- (https://aistudio-api.youthnic.shop). The plaintext secret is returned once by
-- the admin operation and never stored. Callers send the secret; both the Edge
-- admin API and the FastAPI catalog API store and compare SHA-256 hex digests.

create table if not exists public.organization_api_keys (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  key_prefix text not null,
  key_hash text not null unique,
  scopes text[] not null default array['catalog.read']::text[],
  created_by_member_id uuid references public.organization_members(id) on delete set null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  last_used_at timestamptz
);

create index if not exists organization_api_keys_org_idx
  on public.organization_api_keys (organization_id, created_at desc);

create table if not exists public.organization_api_sessions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  api_key_id uuid not null references public.organization_api_keys(id) on delete cascade,
  token_hash text not null unique,
  token_prefix text not null,
  label text not null default '',
  expires_at timestamptz not null,
  created_by_member_id uuid references public.organization_members(id) on delete set null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  last_used_at timestamptz,
  check (char_length(label) <= 80)
);

create index if not exists organization_api_sessions_org_idx
  on public.organization_api_sessions (organization_id, created_at desc);

create index if not exists organization_api_sessions_key_idx
  on public.organization_api_sessions (api_key_id);

-- The catalog API looks a SKU up by its code (job_data.skuId) and by its title.
create index if not exists generation_jobs_org_lower_sku_idx
  on public.generation_jobs (org_id, lower(sku_name));

alter table public.organization_api_keys enable row level security;
alter table public.organization_api_sessions enable row level security;

revoke all on public.organization_api_keys from public, anon, authenticated;
revoke all on public.organization_api_sessions from public, anon, authenticated;
grant all on public.organization_api_keys to service_role;
grant all on public.organization_api_sessions to service_role;
