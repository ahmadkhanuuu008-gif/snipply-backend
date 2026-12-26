-- ============================================================================
-- Snipply: guest/signed-in clip usage accounting  (run in Supabase SQL editor)
--
-- 1. public.usage  — counters (guest user / guest IP / guest daily combined)
-- 2. claim_clip_slot / refund_clip_slot — atomic RPCs, service-role only
--    (clients can't call them, can't read them, can't edit counters)
-- ============================================================================

-- ── 1. usage table ──────────────────────────────────────────────────────────
create table if not exists public.usage (
  scope      text not null check (scope in ('user', 'ip', 'daily')),
  key        text not null,          -- user id | ip hash | 'guest'
  period     text not null,          -- 'YYYY-MM' (monthly) or 'YYYY-MM-DD' (daily)
  clips_used integer not null default 0 check (clips_used >= 0),
  updated_at timestamptz not null default now(),
  primary key (scope, key, period)
);

alter table public.usage enable row level security;

-- No client access at all: RLS on with zero policies + explicit revokes.
-- (Backend uses the service-role key, which bypasses RLS.)
revoke all on table public.usage from public, anon, authenticated;
drop policy if exists "usage no client access" on public.usage;  -- in case one exists

-- ── 2. atomic claim (increment-first-then-check, consistent lock order) ─────
create or replace function public.claim_clip_slot(
  p_user_id    uuid,
  p_is_guest   boolean,
  p_ip_hash    text,
  p_user_limit integer,
  p_ip_limit   integer,
  p_daily_limit integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_period   text := to_char(now(), 'YYYY-MM');
  v_day      text := to_char(now(), 'YYYY-MM-DD');
  v_used     integer;
begin
  -- Lock order is always daily -> ip -> user so concurrent claims never deadlock.

  -- 2a. daily cap for ALL guests combined
  if p_is_guest and p_daily_limit > 0 then
    insert into usage (scope, key, period, clips_used)
      values ('daily', 'guest', v_day, 0)
      on conflict do nothing;
    update usage set clips_used = clips_used + 1, updated_at = now()
      where scope = 'daily' and key = 'guest' and period = v_day
      returning clips_used into v_used;
    if v_used > p_daily_limit then
      update usage set clips_used = clips_used - 1, updated_at = now()
        where scope = 'daily' and key = 'guest' and period = v_day;
      return jsonb_build_object('ok', false, 'reason', 'daily_limit', 'limit', p_daily_limit);
    end if;
  end if;

  -- 2b. per-IP cap for guests (hashed IP)
  if p_is_guest and p_ip_limit > 0 and p_ip_hash is not null then
    insert into usage (scope, key, period, clips_used)
      values ('ip', p_ip_hash, v_period, 0)
      on conflict do nothing;
    update usage set clips_used = clips_used + 1, updated_at = now()
      where scope = 'ip' and key = p_ip_hash and period = v_period
      returning clips_used into v_used;
    if v_used > p_ip_limit then
      update usage set clips_used = clips_used - 1, updated_at = now()
        where scope = 'ip' and key = p_ip_hash and period = v_period;
      if p_daily_limit > 0 then
        update usage set clips_used = clips_used - 1, updated_at = now()
          where scope = 'daily' and key = 'guest' and period = v_day;
      end if;
      return jsonb_build_object('ok', false, 'reason', 'ip_limit', 'limit', p_ip_limit);
    end if;
  end if;

  -- 2c. per-user monthly cap (guests 30 / signed-in 10 — passed in from env)
  insert into usage (scope, key, period, clips_used)
    values ('user', p_user_id::text, v_period, 0)
    on conflict do nothing;
  update usage set clips_used = clips_used + 1, updated_at = now()
    where scope = 'user' and key = p_user_id::text and period = v_period
    returning clips_used into v_used;
  if v_used > p_user_limit then
    update usage set clips_used = clips_used - 1, updated_at = now()
      where scope = 'user' and key = p_user_id::text and period = v_period;
    if p_is_guest and p_ip_hash is not null and p_ip_limit > 0 then
      update usage set clips_used = clips_used - 1, updated_at = now()
        where scope = 'ip' and key = p_ip_hash and period = v_period;
    end if;
    if p_is_guest and p_daily_limit > 0 then
      update usage set clips_used = clips_used - 1, updated_at = now()
        where scope = 'daily' and key = 'guest' and period = v_day;
    end if;
    return jsonb_build_object('ok', false, 'reason', 'user_limit', 'limit', p_user_limit,
                              'used', v_used - 1);
  end if;

  return jsonb_build_object('ok', true, 'used', v_used, 'limit', p_user_limit);
end;
$$;

-- ── 3. refund (failed jobs are never charged) ───────────────────────────────
create or replace function public.refund_clip_slot(
  p_user_id  uuid,
  p_is_guest boolean,
  p_ip_hash  text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_period text := to_char(now(), 'YYYY-MM');
  v_day    text := to_char(now(), 'YYYY-MM-DD');
begin
  -- Same lock order as claim_clip_slot (daily -> ip -> user) to avoid deadlocks.
  if p_is_guest and p_ip_hash is not null then
    update usage set clips_used = greatest(clips_used - 1, 0), updated_at = now()
      where scope = 'daily' and key = 'guest' and period = v_day;
    update usage set clips_used = greatest(clips_used - 1, 0), updated_at = now()
      where scope = 'ip' and key = p_ip_hash and period = v_period;
  elsif p_is_guest then
    update usage set clips_used = greatest(clips_used - 1, 0), updated_at = now()
      where scope = 'daily' and key = 'guest' and period = v_day;
  end if;

  update usage set clips_used = greatest(clips_used - 1, 0), updated_at = now()
    where scope = 'user' and key = p_user_id::text and period = v_period;
end;
$$;

-- ── 4. lock functions down to the service role ──────────────────────────────
revoke execute on function public.claim_clip_slot(uuid, boolean, text, integer, integer, integer)
  from public, anon, authenticated;
revoke execute on function public.refund_clip_slot(uuid, boolean, text)
  from public, anon, authenticated;
grant execute on function public.claim_clip_slot(uuid, boolean, text, integer, integer, integer)
  to service_role;
grant execute on function public.refund_clip_slot(uuid, boolean, text)
  to service_role;

-- ── sanity check ────────────────────────────────────────────────────────────
select proname, prosecdef, provolatile
from pg_proc where pronamespace = 'public'::regnamespace
  and proname in ('claim_clip_slot', 'refund_clip_slot');
