// Browser-engine jobs (Add Captions / Auto Edit rendered on the user's
// device instead of the Railway worker). Additive route: the old server
// engine (routes/videos.js, routes/autoEdit.js, workers/videoWorker.js)
// is untouched and keeps working exactly as before.
//
// Flow:
//   1. POST /api/browser-jobs/plan     auth + Turnstile + credits gate
//      (3 credits for captions / auto-edit, checked, NOT burned).
//      Creates a draft `videos` row and returns a presigned upload URL
//      for the browser-rendered OUTPUT file.
//   2. Browser renders locally, PUTs the output bytes to uploadUrl.
//   3. POST /api/browser-jobs/complete auth only. Verifies the output
//      object really exists in storage, creates the `clips` row, marks
//      the video completed and burns the 3 credits exactly once.
//
// Credits burn only after success, same rule as the server engine
// (services/credits.js). Idempotency: completion is claimed with a
// conditional draft/failed -> completed update; only the claim winner
// burns. A retry (or a concurrent duplicate) sees status=completed and
// returns the existing clip without burning again. Trade-off, stated
// plainly: if the process dies between the claim and the burn, that job
// is completed but not charged (never double-charged). burnCredits()
// itself also swallows its own errors, so a failed burn cannot be
// detected here — same limitation as the existing engine.
//
// Output size cap: a single presigned PUT is one Supabase Storage
// object, hard-capped at 50MB on this project (see services/storage.js
// MAX_OBJECT_BYTES = 48MB). Larger browser outputs need a chunked/TUS
// or streamed upload endpoint, which does not exist yet — plan rejects
// a declared fileSize over the cap instead of issuing a URL that would
// fail mid-upload.
const { fallbackMetadata } = require('../services/clipMetadata');

const BROWSER_WORKFLOWS = ['captions', 'auto-edit'];
// Must match CREDIT_COSTS.captions / CREDIT_COSTS.autoEdit in
// services/credits.js (both 3). The gate below uses this fixed cost;
// the burn re-derives it via costForWorkflow(workflow).
const BROWSER_JOB_CREDIT_COST = 3;
const MAX_OUTPUT_BYTES = 48 * 1024 * 1024;
const BUCKET = 'snipply-videos'; // same bucket as services/storage.js
const CONTENT_TYPES = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
};
const ACTIVE_STATUSES = ['queued', 'processing', 'uploading', 'transcribing',
  'finding_moments', 'cutting_clips', 'adding_captions', 'finishing', 'pending'];

function normalizeWorkflow(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase().replace(/_/g, '-');
  if (v === 'captions' || v === 'add-captions') return 'captions';
  if (v === 'auto-edit' || v === 'autoedit') return 'auto-edit';
  return null;
}

const cleanText = (v, max) => (typeof v === 'string'
  ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
  : '');

// Parse + validate a /plan body. Pure: used by the pre-gate middleware
// (so a malformed request never reaches the credits check) and again
// by the handler.
function parsePlanBody(body) {
  const b = body && typeof body === 'object' ? body : {};
  const workflow = normalizeWorkflow(b.workflow ?? b.settings?.workflow);
  if (!workflow) {
    return { ok: false, status: 400, code: 'invalid_workflow',
      error: `workflow must be one of: ${BROWSER_WORKFLOWS.join(', ')}` };
  }
  const contentType = typeof b.contentType === 'string' && b.contentType.trim()
    ? b.contentType.trim().toLowerCase() : 'video/mp4';
  if (!CONTENT_TYPES[contentType]) {
    return { ok: false, status: 400, code: 'invalid_content_type',
      error: `contentType must be one of: ${Object.keys(CONTENT_TYPES).join(', ')}` };
  }
  let fileSize = null;
  if (b.fileSize !== undefined && b.fileSize !== null) {
    fileSize = Number(b.fileSize);
    if (!Number.isFinite(fileSize) || fileSize <= 0) {
      return { ok: false, status: 400, code: 'invalid_file_size', error: 'fileSize must be a positive number of bytes' };
    }
    if (fileSize > MAX_OUTPUT_BYTES) {
      return { ok: false, status: 413, code: 'output_too_large',
        error: `Browser-rendered output is limited to ${Math.floor(MAX_OUTPUT_BYTES / (1024 * 1024))}MB for now. Export at a lower size/resolution and try again.` };
    }
  }
  if (b.settings !== undefined && (typeof b.settings !== 'object' || b.settings === null || Array.isArray(b.settings))) {
    return { ok: false, status: 400, code: 'invalid_settings', error: 'settings must be an object' };
  }
  const originalName = cleanText(b.title, 200) || cleanText(b.originalName, 200)
    || cleanText(b.filename, 200)
    || (workflow === 'auto-edit' ? 'Auto Edit (browser)' : 'Captions (browser)');
  return { ok: true, value: { workflow, contentType, fileSize, originalName, settings: b.settings || {} } };
}

function outputFileKeyFor(userId, uuid, contentType) {
  // Not under clips/: deletableStorageKeys() treats a clips/ video
  // file_key as a reused library source and would orphan an abandoned
  // draft's uploaded output. Under browser-outputs/ the draft delete
  // path cleans the object up; after completion the clip row references
  // the same key.
  return `browser-outputs/${userId}/${uuid}.${CONTENT_TYPES[contentType] || 'mp4'}`;
}

function browserJobOf(video) {
  const bj = video?.settings?.browserJob;
  return bj && typeof bj === 'object' && typeof bj.outputFileKey === 'string' && bj.outputFileKey
    ? bj : null;
}

// Default existence check: list the object's folder in the bucket and
// match the exact name. (createSignedUrl alone does not prove the
// object exists, and services/storage.js exports no exists helper.)
async function verifyOutputExistsDefault(supabase, fileKey) {
  const slash = fileKey.lastIndexOf('/');
  const dir = slash > -1 ? fileKey.slice(0, slash) : '';
  const base = slash > -1 ? fileKey.slice(slash + 1) : fileKey;
  const { data, error } = await supabase.storage.from(BUCKET)
    .list(dir, { search: base, limit: 100 });
  if (error) throw new Error(error.message);
  const hit = (data || []).find((o) => o && o.name === base);
  const size = Number(hit?.metadata?.size);
  return { exists: !!hit, size: Number.isFinite(size) ? size : 0 };
}

function defaultDeps() {
  const supabase = require('../config/supabase');
  const { getPresignedUploadUrl, getSignedUrl } = require('../services/storage');
  const { burnCredits, costForWorkflow } = require('../services/credits');
  const { v4: uuidv4 } = require('uuid');
  return {
    supabase,
    getPresignedUploadUrl,
    getSignedUrl,
    burnCredits,
    costForWorkflow,
    uuid: uuidv4,
    verifyOutputExists: (fileKey) => verifyOutputExistsDefault(supabase, fileKey),
    validateSettings: require('../services/settingsSchema').validateSettings,
    now: () => new Date(),
  };
}

function createHandlers(depsIn = {}) {
  const deps = { ...defaultDepsLazy(depsIn), ...depsIn };
  const { supabase } = deps;

  async function plan(req, res) {
    try {
      const parsed = parsePlanBody(req.body);
      if (!parsed.ok) return res.status(parsed.status).json({ error: parsed.error, code: parsed.code });
      const { workflow, contentType, originalName, settings } = parsed.value;
      const cost = deps.costForWorkflow(workflow);

      // Same server-side settings validation as POST /videos/:id/process.
      const validated = deps.validateSettings({ ...settings, workflow });
      if (!validated.ok) {
        return res.status(400).json({ error: validated.errors.join('; '), errors: validated.errors, code: 'invalid_settings' });
      }

      const outputFileKey = outputFileKeyFor(req.user.id, deps.uuid(), contentType);
      // Presign first, then insert the draft — same order as
      // POST /api/videos/upload-url.
      const uploadUrl = await deps.getPresignedUploadUrl(outputFileKey, contentType);
      const savedSettings = {
        ...validated.settings,
        workflow,
        browserJob: {
          version: 1,
          engine: 'browser',
          workflow,
          cost,
          outputFileKey,
          contentType,
          creditsBurned: false,
          plannedAt: deps.now().toISOString(),
        },
      };
      const { data: video, error } = await supabase.from('videos').insert({
        user_id: req.user.id,
        file_key: outputFileKey,
        original_name: originalName,
        status: 'draft',
        settings: savedSettings,
      }).select().single();
      if (error) return res.status(500).json({ error: error.message });

      return res.status(201).json({
        videoId: video.id,
        jobId: video.id,
        workflow,
        status: 'draft',
        cost,
        creditsCost: cost,
        uploadUrl,
        uploadMethod: 'PUT',
        contentType,
        fileKey: outputFileKey,
        outputFileKey,
        maxOutputBytes: MAX_OUTPUT_BYTES,
        completePath: '/api/browser-jobs/complete',
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  }

  async function findClip(videoId, userId, fileKey) {
    const { data } = await supabase.from('clips').select('*')
      .eq('video_id', videoId).eq('user_id', userId).eq('file_key', fileKey)
      .order('created_at', { ascending: true }).limit(1);
    return (data && data[0]) || null;
  }

  // Insert the clip row, preferring the metadata columns and retrying
  // without them when the migration has not run — same pattern as
  // routes/autoEdit.js and workers/videoWorker.js.
  async function ensureClip(video, workflow, meta, duration) {
    const existing = await findClip(video.id, video.user_id, browserJobOf(video).outputFileKey);
    if (existing) return existing;
    const clipRow = {
      video_id: video.id,
      user_id: video.user_id,
      title: meta.title,
      download_url: '',
      file_key: browserJobOf(video).outputFileKey,
      start_time: 0,
      end_time: duration,
      virality_score: meta.score,
      duration,
      model: workflow === 'auto-edit' ? 'browser-auto-edit' : 'browser-captions',
    };
    let result = await supabase.from('clips')
      .insert({ ...clipRow, description: meta.description, hashtags: meta.hashtags, tags: meta.tags })
      .select().single();
    if (result.error && /description|hashtags|tags|schema cache|column/i.test(result.error.message || '')) {
      result = await supabase.from('clips').insert(clipRow).select().single();
    }
    if (result.error) throw new Error(result.error.message);
    return result.data;
  }

  async function completedResponse(res, video, clip, meta, extra) {
    let downloadUrl = null;
    try { downloadUrl = await deps.getSignedUrl(browserJobOf(video).outputFileKey, 6 * 24 * 3600); } catch { /* url is best-effort */ }
    return res.json({
      videoId: video.id,
      jobId: video.id,
      status: 'completed',
      workflow: browserJobOf(video).workflow,
      clipId: clip?.id || null,
      clip: clip || null,
      downloadUrl,
      url: downloadUrl,
      metadata: meta || null,
      ...extra,
    });
  }

  async function complete(req, res) {
    try {
      const b = req.body && typeof req.body === 'object' ? req.body : {};
      const videoId = typeof (b.videoId ?? b.jobId ?? b.id) === 'string' ? (b.videoId ?? b.jobId ?? b.id) : '';
      if (!videoId) return res.status(400).json({ error: 'videoId is required', code: 'video_id_required' });
      let duration = 0;
      if (b.duration !== undefined && b.duration !== null) {
        duration = Number(b.duration);
        if (!Number.isFinite(duration) || duration < 0 || duration > 6 * 3600) {
          return res.status(400).json({ error: 'duration must be a number of seconds between 0 and 21600', code: 'invalid_duration' });
        }
        duration = Math.round(duration * 10) / 10;
      }

      const { data: video } = await supabase.from('videos').select('*')
        .eq('id', videoId).eq('user_id', req.user.id).maybeSingle();
      if (!video) return res.status(404).json({ error: 'Video not found', code: 'not_found' });
      const bj = browserJobOf(video);
      if (!bj) {
        return res.status(400).json({ error: 'This video is not a browser-engine job. Start one with POST /api/browser-jobs/plan.', code: 'not_browser_job' });
      }
      const workflow = normalizeWorkflow(bj.workflow) || 'captions';
      const cost = deps.costForWorkflow(workflow);
      if (ACTIVE_STATUSES.includes(video.status)) {
        return res.status(409).json({ error: 'This video is being processed by the server engine', code: 'already_processing' });
      }
      if (!['draft', 'failed', 'completed'].includes(video.status)) {
        return res.status(409).json({ error: `Cannot complete a video in status '${video.status}'`, code: 'invalid_status' });
      }

      // The output must really be in storage before anything is charged.
      const output = await deps.verifyOutputExists(bj.outputFileKey);
      if (!output.exists || !(output.size > 0)) {
        return res.status(409).json({
          error: 'Rendered output not found in storage yet. Upload it to the plan uploadUrl, then call complete again.',
          code: 'output_not_uploaded',
        });
      }

      const metaIn = b.metadata && typeof b.metadata === 'object' ? b.metadata : {};
      const meta = fallbackMetadata({
        title: cleanText(b.title, 120) || cleanText(metaIn.title, 120) || video.original_name
          || (workflow === 'auto-edit' ? 'Auto Edit' : 'Captioned video'),
        description: b.description ?? metaIn.description,
        hashtags: b.hashtags ?? metaIn.hashtags,
        tags: b.tags ?? metaIn.tags,
        score: b.viralityScore ?? b.score ?? metaIn.viralityScore ?? metaIn.score,
        start: 0,
        end: duration,
      }, cleanText(b.transcriptText, 4000));

      // Idempotent retry: already completed -> return the clip, no burn.
      // ensureClip also heals a completed row whose clip insert was lost.
      if (video.status === 'completed') {
        const clip = await ensureClip(video, workflow, meta, duration);
        return completedResponse(res, video, clip, meta, {
          alreadyCompleted: true, creditsBurned: false, cost, outputSize: output.size,
        });
      }

      // Claim completion atomically (conditional update). Only the
      // winner proceeds to clip insert + credit burn.
      const completedAt = deps.now().toISOString();
      const claimedSettings = {
        ...(video.settings || {}),
        workflow,
        browserJob: { ...bj, workflow, cost, creditsBurned: true, completedAt },
      };
      const claim = await supabase.from('videos').update({
        status: 'completed', clips_count: 1, error: null, settings: claimedSettings,
      }).eq('id', video.id).eq('user_id', req.user.id)
        .in('status', ['draft', 'failed']).select();
      if (claim.error) return res.status(500).json({ error: claim.error.message });
      if (!claim.data || !claim.data.length) {
        // Lost the race: another complete() claimed it. Return its
        // result without burning.
        const { data: fresh } = await supabase.from('videos').select('*')
          .eq('id', video.id).eq('user_id', req.user.id).maybeSingle();
        if (fresh && fresh.status === 'completed' && browserJobOf(fresh)) {
          const clip = await findClip(fresh.id, fresh.user_id, bj.outputFileKey);
          return completedResponse(res, fresh, clip, meta, {
            alreadyCompleted: true, creditsBurned: false, cost, outputSize: output.size,
          });
        }
        return res.status(409).json({ error: 'This job was just completed or changed state. Try again.', code: 'completion_conflict' });
      }

      let clip;
      try {
        clip = await ensureClip(video, workflow, meta, duration);
      } catch (err) {
        // Roll the claim back so a retry can complete (and burn) cleanly.
        try {
          await supabase.from('videos').update({ status: 'draft', settings: video.settings })
            .eq('id', video.id).eq('user_id', req.user.id).eq('status', 'completed');
        } catch { /* retry path heals a stuck completed row */ }
        return res.status(500).json({ error: `Could not save the finished clip: ${err.message}`, code: 'clip_insert_failed' });
      }

      // Burn exactly once, only here, only after verified success.
      try {
        await deps.burnCredits(req.user.id, cost);
      } catch (err) {
        console.error('[browser-jobs] burn failed after completion:', err.message);
      }

      // Persist per-clip metadata the way the worker does
      // (settings.clipMetadata), plus the clip id on the job record.
      try {
        await supabase.from('videos').update({
          settings: {
            ...claimedSettings,
            browserJob: { ...claimedSettings.browserJob, clipId: clip.id },
            clipMetadata: {
              ...(video.settings?.clipMetadata || {}),
              ...(clip.id ? { [clip.id]: meta } : {}),
              0: meta,
            },
          },
        }).eq('id', video.id);
      } catch { /* metadata persistence is best-effort */ }

      return completedResponse(res, { ...video, settings: claimedSettings }, clip, meta, {
        alreadyCompleted: false, creditsBurned: true, cost, outputSize: output.size,
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  }

  return { plan, complete };
}

// Defaults are required lazily so unit tests can inject fakes without
// express / supabase-js installed; production createRouter() loads them.
function defaultDepsLazy(injected) {
  const needed = ['supabase', 'getPresignedUploadUrl', 'getSignedUrl', 'burnCredits',
    'costForWorkflow', 'uuid', 'verifyOutputExists', 'validateSettings', 'now'];
  if (needed.every((k) => injected[k])) return {};
  return defaultDeps();
}

function validatePlanMiddleware(req, res, next) {
  const parsed = parsePlanBody(req.body);
  if (!parsed.ok) return res.status(parsed.status).json({ error: parsed.error, code: parsed.code });
  return next();
}

function createRouter(depsIn = {}) {
  const express = depsIn.express || require('express');
  const auth = depsIn.auth || require('../middleware/auth');
  const turnstile = depsIn.turnstile || require('../middleware/turnstile');
  const usageLimit = depsIn.usageLimit || require('../middleware/usageLimit');
  const handlers = createHandlers(depsIn);
  const router = express.Router();
  // Gate check only (usageLimit never burns; burn happens in complete).
  router.post('/plan', auth, turnstile, validatePlanMiddleware, usageLimit(BROWSER_JOB_CREDIT_COST), handlers.plan);
  router.post('/complete', auth, handlers.complete);
  return router;
}

module.exports = {
  createRouter,
  createHandlers,
  parsePlanBody,
  normalizeWorkflow,
  outputFileKeyFor,
  browserJobOf,
  verifyOutputExistsDefault,
  BROWSER_WORKFLOWS,
  BROWSER_JOB_CREDIT_COST,
  MAX_OUTPUT_BYTES,
};
