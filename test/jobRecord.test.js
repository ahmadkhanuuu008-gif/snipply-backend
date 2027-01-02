const test = require('node:test');
const assert = require('node:assert');
const { JOB_FIELDS, buildJobRecord, settingsWithJob, jobFromVideo, sanitizeConfig } =
  require('../src/services/jobRecord');

test('every job has all eight fields', () => {
  const job = buildJobRecord(null, {
    user_id: 'user-1',
    original_video_storage_key: 'uploads/user-1/original.mp4',
    processing_configuration: { workflow: 'clips', captionStyle: 'Simple' },
    status: 'queued',
  });
  for (const field of JOB_FIELDS) assert.ok(field in job, `missing ${field}`);
  assert.match(job.job_id, /^[0-9a-f-]{36}$/);
  assert.strictEqual(job.retry_counter, 0);
  assert.deepStrictEqual(job.generated_clip_storage_keys, []);
  assert.strictEqual(job.error_information, null);
});

test('job id is stable and retry counter increments on re-queue', () => {
  const first = buildJobRecord(null, { user_id: 'u', status: 'failed' });
  const retry = buildJobRecord(first, { status: 'queued', incrementRetry: true });
  assert.strictEqual(retry.job_id, first.job_id);
  assert.strictEqual(retry.retry_counter, 1);
});

test('config drops secrets and huge transcript payloads', () => {
  const clean = sanitizeConfig({
    workflow: 'clips', apiKey: 'nope', browserTranscript: { words: [1, 2, 3] },
    nested: { token: 'nope', captionStyle: 'Duo' },
  });
  assert.strictEqual(clean.workflow, 'clips');
  assert.ok(!('apiKey' in clean) && !('browserTranscript' in clean));
  assert.strictEqual(clean.nested.captionStyle, 'Duo');
  assert.ok(!('token' in clean.nested));
});

test('legacy video row derives a complete job record', () => {
  const job = jobFromVideo(
    { id: 'video-1', user_id: 'user-1', file_key: 'uploads/user-1/a.mp4',
      status: 'failed', error: 'boom', settings: { workflow: 'clips' } },
    [{ file_key: 'clips/user-1/video-1/clip-1.mp4' }],
  );
  for (const field of JOB_FIELDS) assert.ok(field in job, `missing ${field}`);
  assert.strictEqual(job.job_id, 'video-1');
  assert.deepStrictEqual(job.generated_clip_storage_keys,
    ['clips/user-1/video-1/clip-1.mp4']);
  assert.strictEqual(job.error_information.message, 'boom');
});

test('settingsWithJob preserves other settings', () => {
  const { settings, job } = settingsWithJob(
    { workflow: 'captions', sourceClipId: 'clip-9' },
    { user_id: 'u', status: 'draft' },
  );
  assert.strictEqual(settings.sourceClipId, 'clip-9');
  assert.strictEqual(settings.job.job_id, job.job_id);
});
