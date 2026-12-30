-- Snipply credits: 60 credits/month per signed-in user.
-- Costs: AI clipping run 6, captions-only run 3, Auto Edit run 3 (~10 clipping runs/month).
-- Balance = credits_limit - credits_used; 0 = limit reached. Refills on the 1st (backend reset).
alter table public.users alter column credits_limit set default 60;
update public.users set credits_limit = 60 where coalesce(credits_limit, 0) = 0;
-- Seed this month's burn from the old clip counter so nobody gets a free refill mid-month.
update public.users
set credits_used = least(60, coalesce(clips_this_month, 0) * 6)
where coalesce(credits_used, 0) = 0
  and last_reset is not null
  and date_trunc('month', last_reset) = date_trunc('month', now());
