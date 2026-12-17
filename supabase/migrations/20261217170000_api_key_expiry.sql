-- API keys and sessions can last until revoked. expires_at null means never.

alter table public.organization_api_keys
  add column if not exists expires_at timestamptz;

alter table public.organization_api_sessions
  alter column expires_at drop not null;
