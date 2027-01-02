const router = require('express').Router();
const auth = require('../middleware/auth');
const usageLimit = require('../middleware/usageLimit');
const turnstile = require('../middleware/turnstile');
const crypto = require('crypto');
const supabase = require('../config/supabase');
const { getPresignedUploadUrl, getSignedUrl, getVideoSourceUrl, uploadFile, uploadVideoFile, deleteFile } = require('../services/storage');
const { validateSettings } = require('../services/settingsSchema');
const { mergeClipMetadata } = require('../services/clipMetadata');
const { isStaleVideo, staleErrorMessage, canDeleteVideo, deletableStorageKeys } = require('../services/projects');
const { getYouTubeVideoId } = require('../services/youtube');
const { getYouTubeTitle } = require('../services/videoTitle');
const { addVideoJob } = require('../services/queue');
const { settingsWithJob, jobFromVideo, persistJob, errorInformation } = require('../services/jobRecord');
const { v4: uuidv4 } = require('uuid');
const multer = require('multer');
const fs = require('fs');
const os = require('os');
const path = require('path');
const MAX_UPLOAD_BYTES = 400 * 1024 * 1024;
const upload = multer({
  dest: path.join(os.tmpdir(), 'snipply-uploads'),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
});
// Multer errors (e.g. file too large) must return JSON, not Express's
// default HTML error page, so the frontend can show the real reason.
const uploadSingle = (req, res, next) => upload.single('file')(req, res, (err) => {
  if (!err) return next();
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ error: 'File too large. Free uploads up to 400MB — use a YouTube link for longer videos.' });
  }
  return res.status(400).json({ error: err.message || 'Upload failed' });
});

// Mark very old draft/active projects failed so they stop looking alive
// forever (dead worker, abandoned draft). Returns the possibly-updated row.
async function markStaleIfNeeded(video) {
  if (!video || !isStaleVideo(video)) return video;
  const error = staleErrorMessage(video);
  try {
    await persistJob(supabase, video.id, video.settings || {}, {
      user_id: video.user_id, original_video_storage_key: video.file_key || null,
      status: 'failed', error_information: errorInformation(error, video.status, video.settings?.job?.retry_counter),
    }, { error });
  } catch { /* marking is best-effort; still report the stale state */ }
  return { ...video, status: 'failed', error };
}

// GET /api/videos — list user's videos
router.get('/', auth, async (req, res) => {
  try {
    const { data: videos } = await supabase
      .from('videos')
      .select('id, user_id, original_name, status, clips_count, error, youtube_url, file_key, created_at, settings')
      .eq('user_id', req.user.id)
      .order('created_at', { ascending: false })
      .limit(25);
    const cleaned = [];
    for (const video of videos || []) {
      const fresh = await markStaleIfNeeded(video);
      const { settings, ...rest } = fresh;
      cleaned.push({ ...rest, job: jobFromVideo(fresh) });
    }
    res.json(cleaned);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/videos/usage — credits balance for banner
router.get('/usage', auth, async (req, res) => {
  try {
    const { getCredits } = require('../services/credits');
    const credits = await getCredits(req.user.id);
    res.json({
      ...credits,
      used: credits.credits_used,
      limit: credits.credits_limit,
      plan: 'free'
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/videos/from-clip {clipId} — new draft project reusing a library
// clip as its source. The draft references the clip's file_key and records
// settings.sourceClipId so processing/deletion never deletes the source file.
router.post('/from-clip', auth, async (req, res) => {
  try {
    const clipId = req.body?.clipId;
    if (!clipId || typeof clipId !== 'string') {
      return res.status(400).json({ error: 'clipId is required' });
    }
    const { data: clip } = await supabase.from('clips').select('*')
      .eq('id', clipId).eq('user_id', req.user.id).maybeSingle();
    if (!clip?.file_key) return res.status(404).json({ error: 'Clip not found' });

    const { settings } = settingsWithJob({
      workflow: 'clips',
      sourceClipId: clip.id,
      clipMetadata: {
        [clip.id]: {
          title: clip.title || undefined,
          score: clip.virality_score ?? undefined,
          description: clip.description || undefined,
          hashtags: clip.hashtags || undefined,
          tags: clip.tags || undefined,
        },
      },
    }, {
      user_id: req.user.id,
      original_video_storage_key: clip.file_key,
      processing_configuration: { workflow: 'clips', sourceClipId: clip.id },
      status: 'draft',
    });
    const { data: video, error } = await supabase.from('videos').insert({
      user_id: req.user.id,
      file_key: clip.file_key,
      original_name: clip.title || 'Library clip',
      status: 'draft',
      settings,
    }).select().single();
    if (error) return res.status(500).json({ error: error.message });
    res.json({ videoId: video.id, jobId: settings.job.job_id, job: jobFromVideo({ ...video, settings }), draft: true, sourceClipId: clip.id, title: video.original_name });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET presigned URL for direct upload
router.post('/upload-url', auth, turnstile, async (req, res) => {
  try {
    const { filename, contentType, fileSize } = req.body;

    // Free tier upload cap: 400MB (processing runs on free infrastructure)
    const maxSize = 400 * 1024 * 1024;
    if (fileSize > maxSize) {
      return res.status(400).json({
        error: 'File too large. Free uploads up to 400MB — use a YouTube link for longer videos.'
      });
    }

    const fileKey = `uploads/${req.user.id}/${uuidv4()}-${(filename || 'video.mp4').replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const uploadUrl = await getPresignedUploadUrl(fileKey, contentType || 'video/mp4');

    // Create video record in DB (with its job record)
    const { settings: draftSettings } = settingsWithJob({}, {
      user_id: req.user.id, original_video_storage_key: fileKey,
      processing_configuration: { workflow: 'clips' }, status: 'draft',
    });
    const { data: video, error: insertErr } = await supabase
      .from('videos')
      .insert({
        user_id: req.user.id,
        file_key: fileKey,
        original_name: filename || 'Uploaded video',
        status: 'draft',
        settings: draftSettings
      })
      .select()
      .single();

    if (insertErr) return res.status(500).json({ error: insertErr.message });

    res.json({ uploadUrl, videoId: video.id, jobId: draftSettings.job.job_id, job: jobFromVideo({ ...video, settings: draftSettings }), fileKey });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Upload a user-provided soundtrack for an existing draft.
router.post('/:videoId/music-upload-url', auth, async (req, res) => {
  try {
    const { filename, contentType, fileSize } = req.body || {};
    if (!Number.isFinite(fileSize) || fileSize <= 0 || fileSize > 25 * 1024 * 1024 ||
        !/^audio\//i.test(contentType || '')) {
      return res.status(400).json({ error: 'Choose an audio file up to 25MB.' });
    }
    const { data: video } = await supabase.from('videos').select('id,status')
      .eq('id', req.params.videoId).eq('user_id', req.user.id).single();
    if (!video || !['draft', 'failed'].includes(video.status)) {
      return res.status(404).json({ error: 'Editable video not found.' });
    }
    const fileKey = `music/${req.user.id}/${video.id}/${uuidv4()}-${String(filename || 'audio').replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const uploadUrl = await getPresignedUploadUrl(fileKey, contentType);
    res.json({ uploadUrl, fileKey });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Download music from a URL and upload to storage for an existing draft.
router.post('/:videoId/music-from-url', auth, async (req, res) => {
  try {
    const { url } = req.body || {};
    if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
      return res.status(400).json({ error: 'Provide a valid audio URL.' });
    }
    const { data: video } = await supabase.from('videos').select('id,status')
      .eq('id', req.params.videoId).eq('user_id', req.user.id).single();
    if (!video || !['draft', 'failed'].includes(video.status)) {
      return res.status(404).json({ error: 'Editable video not found.' });
    }
    // Download with size limit (25MB)
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000); // 30s timeout
    const resp = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!resp.ok) throw new Error(`Download failed (HTTP ${resp.status})`);
    const contentType = resp.headers.get('content-type') || '';
    if (!contentType.startsWith('audio/') && !contentType.includes('mpeg') && !contentType.includes('wav')) {
      // Still allow if extension suggests audio
      const ext = url.split('?')[0].split('.').pop()?.toLowerCase();
      if (!['mp3','wav','m4a','aac','ogg','flac'].includes(ext)) {
        return res.status(400).json({ error: 'URL does not point to an audio file.' });
      }
    }
    const arrayBuffer = await resp.arrayBuffer();
    if (arrayBuffer.byteLength > 25 * 1024 * 1024) {
      return res.status(400).json({ error: 'Music file is too large (max 25MB).' });
    }
    const buffer = Buffer.from(arrayBuffer);
    const ext = url.split('?')[0].split('.').pop()?.toLowerCase() || 'mp3';
    const fileKey = `music/${req.user.id}/${video.id}/${uuidv4()}-download.${ext}`;
    await uploadFile(fileKey, buffer, contentType || 'audio/mpeg');
    res.json({ fileKey });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Stream a video file directly to storage (for files >50MB where signed URLs fail).
// Requires an existing draft video (created via /upload-url).
router.post('/:videoId/upload', auth, uploadSingle, async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file provided' });
    const { data: video, error: vErr } = await supabase.from('videos').select('id,file_key,status')
      .eq('id', req.params.videoId).eq('user_id', req.user.id).single();
    if (vErr || !video || !['draft', 'failed'].includes(video.status)) {
      try { fs.unlinkSync(req.file.path); } catch {}
      return res.status(404).json({ error: 'Editable video not found' });
    }
    const fileKey = video.file_key || `uploads/${req.user.id}/${uuidv4()}-${(req.file.originalname || 'video.mp4').replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    // Stream the file into storage from disk. uploadVideoFile splits files
    // larger than Supabase's 50MB per-object cap across part objects and
    // writes a manifest, so uploads keep working up to 400MB.
    const { parts } = await uploadVideoFile(req.file.path, fileKey, req.file.mimetype || 'video/mp4');
    try { fs.unlinkSync(req.file.path); } catch {}
    if (!video.file_key) {
      await supabase.from('videos').update({ file_key: fileKey }).eq('id', video.id);
    }
    res.json({ fileKey, ...(parts > 0 ? { parts } : {}) });
  } catch (err) {
    if (req.file) { try { fs.unlinkSync(req.file.path); } catch {} }
    res.status(500).json({ error: err.message });
  }
});

// Process a YouTube URL (signed-in user + credits gate)
// Pass { draft: true } to only create the video record (status 'draft') so the
// user can configure Clip Settings before any processing starts.
router.post('/youtube', auth, turnstile, usageLimit, async (req, res) => {
  try {
    const { url, draft } = req.body;

    if (!url) {
      return res.status(400).json({ error: 'YouTube URL is required' });
    }

    const videoId = getYouTubeVideoId(url);
    if (!videoId) {
      return res.status(400).json({ error: 'Invalid YouTube URL' });
    }

    const userId = req.user.id;
    const title = await getYouTubeTitle(url);

    // Create video record in DB (with its job record)
    const { settings: ytSettings } = settingsWithJob({}, {
      user_id: userId, original_video_storage_key: `youtube/${userId}/${videoId}`,
      processing_configuration: { workflow: 'clips', source: 'youtube', youtubeUrl: url },
      status: draft ? 'draft' : 'queued',
    });
    const { data: video, error } = await supabase
      .from('videos')
      .insert({
        user_id: userId,
        file_key: `youtube/${userId}/${videoId}`,
        original_name: title,
        status: draft ? 'draft' : 'queued',
        settings: ytSettings,
        youtube_url: url,
        youtube_id: videoId,
        source: 'youtube',
        original_url: url
      })
      .select()
      .single();

    if (error) {
      return res.status(500).json({ error: error.message });
    }

    // Draft mode: just return the record so the user can review Clip Settings
    if (draft) {
      return res.json({ videoId: video.id, jobId: ytSettings.job.job_id, job: jobFromVideo({ ...video, settings: ytSettings }), title, draft: true });
    }

    // Queue processing (falls back to inline processing if Redis is down).
    // Status is already 'queued' from the insert, so an inline worker's
    // status updates cannot be overwritten by a later queued write.
    await addVideoJob({
      jobId: ytSettings.job.job_id,
      retryCounter: ytSettings.job.retry_counter,
      videoId: video.id,
      userId: userId,
      fileKey: video.file_key,
      youtubeUrl: url
    });

    res.json({
      message: 'Video queued for processing! Clips usually take 2-5 minutes.',
      videoId: video.id,
      jobId: ytSettings.job.job_id,
      job: jobFromVideo({ ...video, settings: ytSettings }),
      title
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Start processing after upload complete (accepts Clip Settings in body)
router.post('/:videoId/process', auth, turnstile, usageLimit, async (req, res) => {
  try {
    const { videoId } = req.params;
    const { settings } = req.body || {};

    // Verify video belongs to user
    const { data: video } = await supabase
      .from('videos')
      .select('*')
      .eq('id', videoId)
      .eq('user_id', req.user.id)
      .single();

    if (!video) {
      return res.status(404).json({ error: 'Video not found' });
    }

    // Guard against double-queueing an already active job
    const activeStatuses = ['queued', 'processing', 'uploading', 'transcribing', 'finding_moments', 'cutting_clips', 'adding_captions', 'finishing'];
    if (activeStatuses.includes(video.status)) {
      return res.status(409).json({ error: 'This video is already being processed' });
    }

    // Validate + normalize Clip Settings server-side before queueing, so the
    // worker renders exactly what was chosen. Existing saved settings sit
    // underneath (preserves sourceClipId / clipMetadata when the client
    // omits them); validated values win for every known key.
    const mergedInput = {
      ...(video.settings || {}),
      ...(settings && typeof settings === 'object' ? settings : {}),
    };
    const validated = validateSettings(mergedInput);
    if (!validated.ok) {
      return res.status(400).json({ error: validated.errors.join('; '), errors: validated.errors });
    }
    const mergedSettings = { ...(video.settings || {}), ...validated.settings };
    // Job record: stable unique job ID, retry counter +1 when re-processing
    // after a finished/failed run, config = the exact validated settings.
    const isRetry = ['failed', 'completed'].includes(video.status);
    const { settings: savedSettings, job } = settingsWithJob(mergedSettings, {
      user_id: req.user.id,
      original_video_storage_key: video.file_key || null,
      processing_configuration: validated.settings,
      status: 'queued',
      incrementRetry: isRetry,
      generated_clip_storage_keys: isRetry ? [] : undefined,
      error_information: null,
    });
    // Mark queued (with the job record) before starting the worker so an
    // inline worker cannot be overwritten by a later status update.
    const { error: saveErr } = await persistJob(supabase, videoId, savedSettings, {
      status: 'queued', error_information: null,
    }, { error: null });
    if (saveErr) return res.status(500).json({ error: saveErr.message });

    try {
      await addVideoJob({
        jobId: job.job_id,
        retryCounter: job.retry_counter,
        videoId: video.id,
        userId: req.user.id,
        fileKey: video.file_key,
        youtubeUrl: video.youtube_url || undefined,
        settings: savedSettings
      });
    } catch (err) {
      await persistJob(supabase, videoId, savedSettings, {
        status: 'failed',
        error_information: errorInformation(err, 'queued', job.retry_counter),
      }, { error: err.message });
      throw err;
    }

    res.json({ message: 'Video queued for processing', videoId, jobId: job.job_id, job });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get video status
router.get('/:videoId/status', auth, async (req, res) => {
  try {
    const { data: video } = await supabase
      .from('videos')
      .select('id, user_id, status, error, clips_count, original_name, created_at, settings, youtube_url, file_key')
      .eq('id', req.params.videoId)
      .eq('user_id', req.user.id)
      .single();

    if (!video) {
      return res.status(404).json({ error: 'Video not found' });
    }
    const fresh = await markStaleIfNeeded(video);
    Object.assign(video, fresh);

    const { clipProgress } = require('../services/clipProgress');
    let sourceUrl = null;
    if (['draft', 'failed'].includes(video.status) && !video.youtube_url && video.file_key) {
      // null when the upload was split across part objects (nothing to sign)
      try { sourceUrl = await getVideoSourceUrl(video.file_key); } catch {}
    }
    const { data: clipRows } = await supabase.from('clips').select('file_key')
      .eq('video_id', video.id).eq('user_id', req.user.id)
      .order('created_at', { ascending: true });
    const { file_key, settings, ...result } = video;
    res.json({ ...result, job: jobFromVideo(video, clipRows || []),
      sourceUrl, progress: clipProgress(video.status) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET clips for a video (with signed playback/download URLs)
router.get('/:videoId/clips', auth, async (req, res) => {
  try {
    const { data: video } = await supabase
      .from('videos')
      .select('id, user_id, settings')
      .eq('id', req.params.videoId)
      .eq('user_id', req.user.id)
      .single();

    if (!video) return res.status(404).json({ error: 'Video not found' });

    // Prefer metadata columns when the migration has run; fall back to the
    // base columns + settings.clipMetadata when they do not exist yet.
    const baseCols = 'id, title, file_key, start_time, end_time, virality_score, duration, created_at';
    let clipsResult = await supabase.from('clips')
      .select(`${baseCols}, description, hashtags, tags`)
      .eq('video_id', req.params.videoId).eq('user_id', req.user.id)
      .order('start_time', { ascending: true });
    if (clipsResult.error) {
      clipsResult = await supabase.from('clips').select(baseCols)
        .eq('video_id', req.params.videoId).eq('user_id', req.user.id)
        .order('start_time', { ascending: true });
    }
    const storedMeta = video.settings?.clipMetadata || {};
    const clips = (clipsResult.data || []).map((clip, i) =>
      mergeClipMetadata(clip, storedMeta[clip.id] || storedMeta[String(i)]));

    const withUrls = [];
    for (const clip of clips || []) {
      try {
        const url = await getSignedUrl(clip.file_key, 6 * 24 * 3600);
        withUrls.push({ ...clip, url });
      } catch {
        withUrls.push({ ...clip, url: null });
      }
    }
    res.json(withUrls);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE /api/videos/:id — owner-only project delete. Active jobs block
// unless stale. Clip rows + storage are removed, except files still
// referenced by another project/clip (reused library clip source).
router.delete('/:videoId', auth, async (req, res) => {
  try {
    const { data: video } = await supabase.from('videos').select('*')
      .eq('id', req.params.videoId).eq('user_id', req.user.id).maybeSingle();
    if (!video) return res.status(404).json({ error: 'Video not found' });

    const verdict = canDeleteVideo(video);
    if (!verdict.ok) return res.status(409).json({ error: verdict.reason });

    const { data: clips } = await supabase.from('clips').select('id, file_key')
      .eq('video_id', video.id).eq('user_id', req.user.id);

    const candidateKeys = deletableStorageKeys(video, clips || []);
    const referenced = new Set();
    if (candidateKeys.length) {
      const [{ data: otherVideos }, { data: otherClips }] = await Promise.all([
        supabase.from('videos').select('file_key').in('file_key', candidateKeys).neq('id', video.id),
        supabase.from('clips').select('file_key').in('file_key', candidateKeys).neq('video_id', video.id),
      ]);
      for (const row of [...(otherVideos || []), ...(otherClips || [])]) {
        if (row.file_key) referenced.add(row.file_key);
      }
    }
    const keysToDelete = deletableStorageKeys(video, clips || [], referenced);

    let storageFailures = 0;
    for (const key of keysToDelete) {
      try { await deleteFile(key); } catch { storageFailures += 1; }
    }

    const { error: clipsErr } = await supabase.from('clips').delete()
      .eq('video_id', video.id).eq('user_id', req.user.id);
    if (clipsErr) return res.status(500).json({ error: clipsErr.message });
    const { error: videoErr } = await supabase.from('videos').delete()
      .eq('id', video.id).eq('user_id', req.user.id);
    if (videoErr) return res.status(500).json({ error: videoErr.message });

    res.json({ ok: true, deleted: true, videoId: video.id,
      clipsDeleted: (clips || []).length, filesDeleted: keysToDelete.length - storageFailures,
      ...(storageFailures ? { storageFailures } : {}) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin: manually trigger monthly reset
router.post('/admin/reset-monthly', async (req, res) => {
  const adminKey = req.headers['x-admin-key'];
  const secret = process.env.ADMIN_SECRET_KEY;
  // Fail closed: unset secret disables this endpoint entirely (never matches
  // a missing header), and comparison is constant-time.
  const ok = !!secret && typeof adminKey === 'string' &&
    adminKey.length === secret.length &&
    crypto.timingSafeEqual(Buffer.from(adminKey), Buffer.from(secret));
  if (!ok) {
    if (!secret) console.error('[admin] ADMIN_SECRET_KEY not set — reset-monthly disabled (failing closed)');
    return res.status(403).json({ error: 'Forbidden' });
  }

  const { error } = await supabase
    .from('users')
    .update({ credits_used: 0, clips_this_month: 0, last_reset: new Date().toISOString() })
    .neq('id', '00000000-0000-0000-0000-000000000000');

  if (error) return res.status(500).json({ error: error.message });
  res.json({ message: 'Monthly credits reset for all users' });
});

module.exports = router;
