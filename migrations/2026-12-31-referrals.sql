-- Referral: friend signs up via invite link and starts using Snipply ->
-- inviter gets +1000 credits added to remaining credits that month
-- (e.g. 3600 + 1000 = 4600). Once per new user (unique invitee).
alter table public.users add column if not exists referral_bonus_credits integer not null default 0;
alter table public.users add column if not exists referral_bonus_month text;
create table if not exists public.referrals (
  id uuid primary key default gen_random_uuid(),
  inviter_id uuid not null,
  invitee_id uuid not null unique,
  credits_awarded integer not null default 1000,
  created_at timestamptz not null default now()
);
create index if not exists referrals_inviter_idx on public.referrals(inviter_id, created_at);
alter table public.referrals enable row level security;
