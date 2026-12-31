create table if not exists public.api_keys (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null,
 name text not null default 'My API key',
 key_hash text not null unique,
 key_prefix text not null,
 credits_used integer not null default 0,
 credits_month text not null default to_char(now(),'YYYY-MM'),
 thumb_count integer not null default 0,
 thumb_day text not null default to_char(now(),'YYYY-MM-DD'),
 refunded_plans jsonb not null default '[]'::jsonb,
 created_at timestamptz not null default now(),
 last_used_at timestamptz,
 revoked_at timestamptz
);
create index if not exists api_keys_user_idx on public.api_keys(user_id);
alter table public.api_keys enable row level security;
alter table public.api_keys add column if not exists cycle_start date not null default current_date;
