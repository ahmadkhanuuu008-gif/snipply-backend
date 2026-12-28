-- ============================================================================
-- Snipply: RLS hardening  (run in Supabase SQL editor, after guest-usage.sql)
--
-- Requirement: users must not see each other's data, and must not be able to
-- edit their own usage counters. All app DB access is backend-only (service
-- role bypasses RLS), so client roles need the least privilege possible.
-- ============================================================================

-- ── A. Report what is currently open (run this first, share output if unsure) ─
select tablename, policyname, roles, cmd, qual, with_check
from pg_policies
where schemaname = 'public'
  and tablename in ('videos', 'clips', 'users', 'usage')
order by tablename, policyname;

select relname, relrowsecurity, relforcerowsecurity
from pg_class
where relnamespace = 'public'::regnamespace
  and relname in ('videos', 'clips', 'users', 'usage');

-- ── B. Enable RLS everywhere ────────────────────────────────────────────────
alter table public.videos enable row level security;
alter table public.clips  enable row level security;
alter table public.users  enable row level security;
alter table public.usage  enable row level security;   -- already done in guest-usage.sql

-- ── C. Drop every existing client policy on these tables (start clean) ──────
do $$
declare p record;
begin
  for p in
    select policyname, tablename from pg_policies
    where schemaname = 'public'
      and tablename in ('videos', 'clips', 'users')
  loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;

-- ── D. videos: owner-only, all operations ───────────────────────────────────
create policy "videos_select_own" on public.videos
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy "videos_insert_own" on public.videos
  for insert to authenticated
  with check (user_id = (select auth.uid()));

create policy "videos_update_own" on public.videos
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "videos_delete_own" on public.videos
  for delete to authenticated
  using (user_id = (select auth.uid()));

-- ── E. clips: owner-only, all operations ────────────────────────────────────
create policy "clips_select_own" on public.clips
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy "clips_insert_own" on public.clips
  for insert to authenticated
  with check (user_id = (select auth.uid()));

create policy "clips_update_own" on public.clips
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy "clips_delete_own" on public.clips
  for delete to authenticated
  using (user_id = (select auth.uid()));

-- ── F. users: read own row, create own row — NO client updates or deletes ───
-- (usage counters live in public.usage now; clients get zero write access to
--  any of it. Backend writes go through the service role, bypassing RLS.)
create policy "users_select_own" on public.users
  for select to authenticated
  using (id = (select auth.uid()));

create policy "users_insert_own" on public.users
  for insert to authenticated
  with check (id = (select auth.uid()));

-- Deliberately NO update/delete policy on users: a signed-in user cannot
-- change clips_this_month, last_reset, plan, or anything else on their row.

-- ── G. usage: no policies at all (service-role only, see guest-usage.sql) ───
-- (re-stated here so this file is self-contained)
revoke all on table public.usage from public, anon, authenticated;

-- ── H. Verify ───────────────────────────────────────────────────────────────
select tablename, policyname, cmd
from pg_policies
where schemaname = 'public'
  and tablename in ('videos', 'clips', 'users', 'usage')
order by tablename, policyname;
