-- Every processing job has: unique job ID, user ID (videos.user_id),
-- original video storage key, processing configuration, retry counter,
-- current status (videos.status), generated clip storage keys, and error
-- information. The backend already writes all of these into
-- videos.settings.job; this migration adds real columns and backfills them
-- so they are queryable. Safe to run more than once.
alter table public.videos add column if not exists job_id uuid;
alter table public.videos add column if not exists original_video_storage_key text;
alter table public.videos add column if not exists processing_configuration jsonb not null default '{}'::jsonb;
alter table public.videos add column if not exists retry_counter integer not null default 0;
alter table public.videos add column if not exists generated_clip_storage_keys jsonb not null default '[]'::jsonb;
alter table public.videos add column if not exists error_information jsonb;

-- Backfill from the existing row + settings.job where present.
update public.videos v set
  job_id = coalesce(v.job_id, nullif(v.settings->'job'->>'job_id', '')::uuid, v.id),
  original_video_storage_key = coalesce(v.original_video_storage_key, v.file_key),
  processing_configuration = case
    when v.processing_configuration = '{}'::jsonb
      then coalesce(v.settings->'job'->'processing_configuration', v.settings - 'browserTranscript' - 'autoEditWords' - 'clipMetadata' - 'job', '{}'::jsonb)
    else v.processing_configuration end,
  retry_counter = greatest(v.retry_counter, coalesce((v.settings->'job'->>'retry_counter')::integer, 0)),
  error_information = coalesce(v.error_information, v.settings->'job'->'error_information',
    case when v.error is not null
      then jsonb_build_object('message', v.error, 'stage', v.status)
      else null end);

-- Generated clip storage keys from the clips rows.
update public.videos v set generated_clip_storage_keys = coalesce((
  select jsonb_agg(c.file_key order by c.created_at)
  from public.clips c
  where c.video_id = v.id and c.file_key is not null
), '[]'::jsonb)
where v.generated_clip_storage_keys = '[]'::jsonb;

create unique index if not exists videos_job_id_unique on public.videos (job_id);
create index if not exists videos_user_status_idx on public.videos (user_id, status);
