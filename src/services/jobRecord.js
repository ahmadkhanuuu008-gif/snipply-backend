// Every processing job carries one explicit record (Ahmad's list):
//   unique job ID, user ID, original video storage key, processing
//   configuration, retry counter, current status, generated clip storage
//   keys, error information.
// Stored on the videos row inside settings.job so it works live today, and
// mirrored into real columns (job_id, retry_counter, ...) when the
// 2027-01-02-job-fields migration has run — column writes that fail because
// the migration has not run yet fall back to the settings.job write only.
const crypto = require('crypto');

const JOB_FIELDS = [
  'job_id',
  'user_id',
  'original_video_storage_key',
  'processing_configuration',
  'retry_counter',
  'status',
  'generated_clip_storage_keys',
  'error_information',
];

// Config must describe the run without carrying secrets or huge payloads
// (Browser Whisper transcript / preview words live elsewhere in settings).
const DROP_KEYS = new Set(['browserTranscript', 'autoEditWords', 'clipMetadata', 'job']);
const SECRET_KEY = /(api[_-]?key|token|secret|password|authorization)/i;

function sanitizeConfig(value, depth = 0) {
  if (value == null || depth > 4) return value == null ? value : undefined;
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((v) => sanitizeConfig(v, depth + 1)).filter((v) => v !== undefined);
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (DROP_KEYS.has(k) || SECRET_KEY.test(k)) continue;
      const clean = sanitizeConfig(v, depth + 1);
      if (clean !== undefined) out[k] = clean;
    }
    return out;
  }
  if (typeof value === 'string') return value.slice(0, 500);
  return value;
}

function errorInformation(err, stage, retryCounter) {
  if (!err) return null;
  const message = String((err && err.message) || err).slice(0, 2000);
  return {
    message,
    stage: stage || null,
    retry_counter: Number.isFinite(retryCounter) ? retryCounter : 0,
    failed_at: new Date().toISOString(),
  };
}

// Build/refresh the job record. Existing job_id + retry_counter are kept
// (unique per video job); pass incrementRetry on a re-queue after a
// finished/failed run or a BullMQ retry attempt.
function buildJobRecord(existing, patch = {}) {
  const prev = existing && typeof existing === 'object' ? existing : {};
  const now = new Date().toISOString();
  const retry = (Number.isFinite(prev.retry_counter) ? prev.retry_counter : 0)
    + (patch.incrementRetry ? 1 : 0);
  const job = {
    job_id: patch.job_id || prev.job_id || crypto.randomUUID(),
    user_id: patch.user_id || prev.user_id || null,
    original_video_storage_key:
      patch.original_video_storage_key ?? prev.original_video_storage_key ?? null,
    processing_configuration: sanitizeConfig(
      patch.processing_configuration ?? prev.processing_configuration ?? {},
    ) || {},
    retry_counter: Number.isFinite(patch.retry_counter) ? patch.retry_counter : retry,
    status: patch.status || prev.status || 'draft',
    generated_clip_storage_keys: Array.isArray(patch.generated_clip_storage_keys)
      ? [...new Set(patch.generated_clip_storage_keys.filter(Boolean))]
      : (Array.isArray(prev.generated_clip_storage_keys) ? prev.generated_clip_storage_keys : []),
    error_information: patch.error_information !== undefined
      ? patch.error_information
      : (prev.error_information ?? null),
    created_at: prev.created_at || now,
    updated_at: now,
  };
  return job;
}

// Settings object with the job record merged in (other settings preserved).
function settingsWithJob(settings, patch = {}) {
  const base = settings && typeof settings === 'object' ? settings : {};
  const job = buildJobRecord(base.job, patch);
  return { settings: { ...base, job }, job };
}

// Derive the full job record for API responses, including legacy rows that
// predate settings.job (job_id falls back to the unique video id, generated
// keys come from the clips rows).
function jobFromVideo(video, clips = []) {
  if (!video) return null;
  const stored = video.settings?.job;
  const clipKeys = (clips || []).map((c) => c && c.file_key).filter(Boolean);
  const job = buildJobRecord(stored, {
    job_id: stored?.job_id || video.job_id || video.id,
    user_id: video.user_id || stored?.user_id,
    original_video_storage_key: video.file_key || video.original_video_storage_key
      || stored?.original_video_storage_key || null,
    processing_configuration: stored?.processing_configuration
      || sanitizeConfig(video.settings || {}) || {},
    retry_counter: Number.isFinite(video.retry_counter)
      ? video.retry_counter
      : (Number.isFinite(stored?.retry_counter) ? stored.retry_counter : 0),
    status: video.status || stored?.status || 'draft',
    generated_clip_storage_keys: clipKeys.length
      ? clipKeys
      : (video.generated_clip_storage_keys || stored?.generated_clip_storage_keys || []),
    error_information: video.error
      ? (stored?.error_information || errorInformation(video.error, video.status, stored?.retry_counter))
      : (stored?.error_information ?? video.error_information ?? null),
  });
  job.video_id = video.id;
  return job;
}

// Persist job + status (+ optional extra videos columns). Tries the real
// job columns first; if the migration has not run, retries without them so
// settings.job still lands. Returns { job, settings, error }.
async function persistJob(supabase, videoId, settings, patch = {}, extra = {}) {
  const { settings: nextSettings, job } = settingsWithJob(settings, patch);
  const base = { status: job.status, settings: nextSettings, ...extra };
  const withColumns = {
    ...base,
    job_id: job.job_id,
    original_video_storage_key: job.original_video_storage_key,
    processing_configuration: job.processing_configuration,
    retry_counter: job.retry_counter,
    generated_clip_storage_keys: job.generated_clip_storage_keys,
    error_information: job.error_information,
  };
  let { error } = await supabase.from('videos').update(withColumns).eq('id', videoId);
  if (error && /job_id|retry_counter|generated_clip|error_information|processing_configuration|original_video|schema cache|column/i.test(error.message || '')) {
    ({ error } = await supabase.from('videos').update(base).eq('id', videoId));
  }
  return { job, settings: nextSettings, error: error || null };
}

function jobSummary() {
  return {
    fields: JOB_FIELDS,
    stored_in: 'videos.settings.job (+ job columns after migration)',
    applies_to: ['ai-clipper', 'add-captions', 'auto-edit'],
  };
}

module.exports = {
  JOB_FIELDS,
  sanitizeConfig,
  errorInformation,
  buildJobRecord,
  settingsWithJob,
  jobFromVideo,
  persistJob,
  jobSummary,
};
