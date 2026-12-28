-- 2026-12-28-video-progress.sql
-- Real-percent progress column for the processing pipeline.
--
-- The worker writes videos.progress (0..100) at every pipeline stage and
-- GET /api/videos/:id/status selects it. Without this column the status
-- SELECT fails and every video looks "not found", and the worker's
-- stage/completed updates silently fail (videos can never reach 'completed').

alter table public.videos
  add column if not exists progress integer not null default 0;

-- Backfill: videos that finished before this column existed
update public.videos
   set progress = 100
 where status = 'completed'
   and progress = 0;
