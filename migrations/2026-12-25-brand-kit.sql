-- Brand kit: reusable clip-settings preset per account.
-- Written only through the service-role client (API routes); clients can
-- SELECT their own row but never UPDATE users (see 2026-12-24-rls-hardening.sql).

alter table public.users
  add column if not exists brand_kit jsonb;

comment on column public.users.brand_kit is
  'Saved clip-settings preset (look/captions/signature/layout) — service-role writes only';

-- RLS: no new policy needed. users already has:
--   SELECT own row only (rls-hardening), INSERT own, no client UPDATE/DELETE.
-- brand_kit rides along with SELECT; writes happen via the backend service key.
