-- Per-clip publish metadata: description, hashtags, tags.
-- Runtime is live-compatible without this migration: the worker also stores
-- metadata in videos.settings.clipMetadata and the clips APIs merge it, so
-- applying this later only moves the preferred storage to real columns.
alter table public.clips add column if not exists description text;
alter table public.clips add column if not exists hashtags jsonb not null default '[]'::jsonb;
alter table public.clips add column if not exists tags jsonb not null default '[]'::jsonb;
