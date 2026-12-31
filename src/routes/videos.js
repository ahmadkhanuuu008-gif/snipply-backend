const router = require('express').Router();
const auth = require('../middleware/auth');
const usageLimit = require('../middleware/usageLimit');
const turnstile = require('../middleware/turnstile');
const crypto = require('crypto');
const supabase = require('../config/supabase');
const { getPresignedUploadUrl, getSignedUrl, getVideoSourceUrl, uploadFile, uploadVideoFile } = require('../services/storage');
const { getYouTubeVideoId } = require('../services/youtube');
const { getYouTubeTitle } = require('../services/videoTitle');
const { addVideoJob } = require('../services/queue');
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

// GET /api/videos — list user's videos
router.get('/', auth, async (req, res) => {
  try {
    const { data: videos } = await supabase
      .from('videos')
      .select('id, original_name, status, clips_count, error, youtube_url, file_key, created_at')
      .eq('user_id', req.user.id)
      .order('created_at', { ascending: false })
      .limit(25);
    res.json(videos || []);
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

    // Create video record in DB
    const { data: video, error: insertErr } = await supabase
      .from('videos')
      .insert({
        user_id: req.user.id,
        file_key: fileKey,
        original_name: filename || 'Uploaded video',
        status: 'draft'
      })
      .select()
      .single();

    if (insertErr) return res.status(500).json({ error: insertErr.message });

    res.json({ uploadUrl, videoId: video.id, fileKey });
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

    // Create video record in DB
    const { data: video, error } = await supabase
      .from('videos')
      .insert({
        user_id: userId,
        file_key: `youtube/${userId}/${videoId}`,
        original_name: title,
        status: draft ? 'draft' : 'pending',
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
      return res.json({ videoId: video.id, title, draft: true });
    }

    // Queue processing (falls back to inline processing if Redis is down)
    await addVideoJob({
      videoId: video.id,
      userId: userId,
      fileKey: video.file_key,
      youtubeUrl: url
    });

    // Update video status
    await supabase
      .from('videos')
      .update({ status: 'queued' })
      .eq('id', video.id);

    res.json({
      message: 'Video queued for processing! Clips usually take 2-5 minutes.',
      videoId: video.id,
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

    // Persist Clip Settings on the video record (jsonb column)
    const savedSettings = settings && typeof settings === 'object' ? settings : (video.settings || {});
    if (settings && typeof settings === 'object') {
      const { error: saveErr } = await supabase
        .from('videos')
        .update({ settings: savedSettings })
        .eq('id', videoId);
      if (saveErr) return res.status(500).json({ error: saveErr.message });
    }

    // Mark queued before starting the worker so an inline worker cannot be
    // overwritten by a later status update.
    await supabase
      .from('videos')
      .update({ status: 'queued' })
      .eq('id', videoId);

    try {
      await addVideoJob({
        videoId: video.id,
        userId: req.user.id,
        fileKey: video.file_key,
        youtubeUrl: video.youtube_url || undefined,
        settings: savedSettings
      });
    } catch (err) {
      await supabase.from('videos').update({ status: 'failed', error: err.message }).eq('id', videoId);
      throw err;
    }

    res.json({ message: 'Video queued for processing', videoId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get video status
router.get('/:videoId/status', auth, async (req, res) => {
  try {
    const { data: video } = await supabase
      .from('videos')
      .select('id, status, error, clips_count, original_name, created_at, settings, youtube_url, file_key')
      .eq('id', req.params.videoId)
      .eq('user_id', req.user.id)
      .single();

    if (!video) {
      return res.status(404).json({ error: 'Video not found' });
    }

    const { clipProgress } = require('../services/clipProgress');
    let sourceUrl = null;
    if (['draft', 'failed'].includes(video.status) && !video.youtube_url && video.file_key) {
      // null when the upload was split across part objects (nothing to sign)
      try { sourceUrl = await getVideoSourceUrl(video.file_key); } catch {}
    }
    const { file_key, ...result } = video;
    res.json({ ...result, sourceUrl, progress: clipProgress(video.status) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET clips for a video (with signed playback/download URLs)
router.get('/:videoId/clips', auth, async (req, res) => {
  try {
    const { data: video } = await supabase
      .from('videos')
      .select('id, user_id')
      .eq('id', req.params.videoId)
      .eq('user_id', req.user.id)
      .single();

    if (!video) return res.status(404).json({ error: 'Video not found' });

    const { data: clips } = await supabase
      .from('clips')
      .select('id, title, file_key, start_time, end_time, virality_score, duration, created_at')
      .eq('video_id', req.params.videoId)
      .eq('user_id', req.user.id)
      .order('start_time', { ascending: true });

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
