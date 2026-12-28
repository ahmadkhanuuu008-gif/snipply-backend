const router = require('express').Router();
const auth = require('../middleware/auth');
const turnstile = require('../middleware/turnstile');
const supabase = require('../config/supabase');
const { getPresignedUploadUrl, getSignedUrl, uploadFile } = require('../services/storage');
const { getYouTubeVideoId, getYouTubeTitle } = require('../services/youtube');
const { addVideoJob } = require('../services/queue');
const { claimSlot, refundSlot, getUsage, hashIp, isGuestUser, limitMessage, monthPeriod } = require('../services/usage');
const { validateSettings } = require('../services/settingsSchema');
const { validateVideoMeta } = require('../services/uploadValidation');
const { v4: uuidv4 } = require('uuid');

// Everything a clip-start needs to reserve/refund a usage slot
function claimContext(req) {
  const isGuest = isGuestUser(req.user);
  return { userId: req.user.id, isGuest, ipHash: isGuest ? hashIp(req.ip) : null };
}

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

// GET /api/videos/usage — monthly usage for banner
router.get('/usage', auth, async (req, res) => {
  try {
    const usage = await getUsage({ userId: req.user.id, isGuest: isGuestUser(req.user) });
    res.json({
      used: usage.clips_used,
      limit: usage.clips_limit,
      resets_on: usage.resets_on,
      plan: 'free'
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET presigned URL for direct upload (Turnstile-protected; drafts aren't charged)
router.post('/upload-url', auth, turnstile, async (req, res) => {
  try {
    const { filename, contentType, fileSize } = req.body;

    // Extension/MIME allowlist + 400MB cap (bytes are re-sniffed in the worker)
    const meta = validateVideoMeta({ filename, contentType, fileSize });
    if (!meta.ok) return res.status(400).json({ error: meta.error });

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

// Process a YouTube URL (auth + Turnstile + monthly usage limit)
// Pass { draft: true } to only create the video record (status 'draft') so the
// user can configure Clip Settings before any processing starts — drafts are
// NOT charged a slot; the slot is claimed only when processing is requested.
router.post('/youtube', auth, turnstile, async (req, res) => {
  const claim = claimContext(req);
  let claimed = false;
  try {
    const { url, draft } = req.body;

    if (!url) {
      return res.status(400).json({ error: 'YouTube URL is required' });
    }

    const videoId = getYouTubeVideoId(url);
    if (!videoId) {
      return res.status(400).json({ error: 'Invalid YouTube URL' });
    }

    // Non-draft: reserve the slot FIRST (server-side, atomic — parallel
    // requests can't slip past the limit), before any job is created.
    if (!draft) {
      let result;
      try {
        result = await claimSlot(claim);
      } catch (err) {
        console.error('[usage] claim error:', err.message);
        return res.status(503).json({ error: 'Could not verify your free allowance — try again in a moment' });
      }
      if (!result.ok) {
        return res.status(429).json({ error: limitMessage(result) });
      }
      claimed = true;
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
      if (claimed) await refundSlot(claim);
      return res.status(500).json({ error: error.message });
    }

    // Draft mode: just return the record so the user can review Clip Settings
    if (draft) {
      return res.json({ videoId: video.id, title, draft: true });
    }

    // Queue processing (falls back to inline processing if Redis is down)
    try {
      await addVideoJob({
        videoId: video.id,
        userId: userId,
        fileKey: video.file_key,
        youtubeUrl: url,
        claim
      });
    } catch (queueErr) {
      // Queue failed → don't charge for a job that will never run
      claimed = false;
      await refundSlot(claim);
      await supabase.from('videos').update({ status: 'failed', error: queueErr.message }).eq('id', video.id);
      return res.status(500).json({ error: 'Could not queue processing — you were not charged. Try again.' });
    }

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
    if (claimed) await refundSlot(claim);
    res.status(500).json({ error: err.message });
  }
});

// Start processing after upload complete (accepts Clip Settings in body)
// Slot is claimed here, server-side, at job-request time — after the
// double-queue guard and via a conditional status update, so parallel
// requests against the same video can only charge once.
router.post('/:videoId/process', auth, turnstile, async (req, res) => {
  const claim = claimContext(req);
  let claimed = false;
  try {
    const { videoId } = req.params;
    const { settings, saveBrandKit } = req.body || {};

    // Verify video belongs to user
    const { data: video, error: videoErr } = await supabase
      .from('videos')
      .select('*')
      .eq('id', videoId)
      .eq('user_id', req.user.id)
      .single();

    if (videoErr && videoErr.code === 'PGRST116') {
      return res.status(404).json({ error: 'Video not found' });
    }
    if (videoErr) {
      console.error('[process] lookup failed:', videoErr.message);
      return res.status(500).json({ error: `Video lookup failed: ${videoErr.message}` });
    }

    // Guard against double-queueing an already active job
    const activeStatuses = ['queued', 'processing', 'uploading', 'transcribing', 'finding_moments', 'cutting_clips', 'reframing', 'adding_captions', 'applying_look'];
    if (activeStatuses.includes(video.status)) {
      return res.status(409).json({ error: 'This video is already being processed' });
    }

    // Validate + normalize Clip Settings — the worker only ever sees settings
    // that passed the schema, so output matches what the user chose.
    const incoming = settings && typeof settings === 'object' && !Array.isArray(settings)
      ? { ...(video.settings || {}), ...settings }
      : (video.settings || {});
    const validated = validateSettings(incoming);
    if (!validated.ok) {
      return res.status(400).json({ error: 'Invalid clip settings', details: validated.errors });
    }
    const savedSettings = validated.settings;
    const { error: saveErr } = await supabase
      .from('videos')
      .update({ settings: savedSettings })
      .eq('id', videoId);
    if (saveErr) return res.status(500).json({ error: saveErr.message });

    // Optionally persist this look as the account's brand kit
    if (saveBrandKit) {
      try {
        const { saveBrandKitFor } = require('../services/brandKit');
        await saveBrandKitFor(req.user.id, savedSettings);
      } catch (err) {
        console.log(`[brandKit] save failed: ${err.message}`);
      }
    }

    // Reserve a clip slot (atomic — parallel requests can't bypass the limit)
    let result;
    try {
      result = await claimSlot(claim);
    } catch (err) {
      console.error('[usage] claim error:', err.message);
      return res.status(503).json({ error: 'Could not verify your free allowance — try again in a moment' });
    }
    if (!result.ok) {
      return res.status(429).json({ error: limitMessage(result) });
    }
    claimed = true;

    // Conditional status flip: only one concurrent request wins; anyone else
    // gets a 409 and their reservation is refunded.
    const { data: flipped } = await supabase
      .from('videos')
      .update({ status: 'queued' })
      .eq('id', videoId)
      .in('status', ['draft', 'pending', 'completed', 'failed'])
      .select('id');
    if (!flipped || flipped.length === 0) {
      claimed = false;
      await refundSlot(claim);
      return res.status(409).json({ error: 'This video is already being processed' });
    }

    // Add to processing queue (settings + youtube URL ride along in job data;
    // claim rides along so a worker failure can refund the slot)
    try {
      await addVideoJob({
        videoId: video.id,
        userId: req.user.id,
        fileKey: video.file_key,
        youtubeUrl: video.youtube_url || undefined,
        settings: savedSettings,
        claim
      });
    } catch (queueErr) {
      claimed = false;
      await refundSlot(claim);
      await supabase.from('videos').update({ status: video.status }).eq('id', videoId);
      return res.status(500).json({ error: 'Could not queue processing — you were not charged. Try again.' });
    }

    res.json({ message: 'Video queued for processing', videoId });
  } catch (err) {
    if (claimed) await refundSlot(claim);
    res.status(500).json({ error: err.message });
  }
});

// Get video status
router.get('/:videoId/status', auth, async (req, res) => {
  try {
    const { data: video, error } = await supabase
      .from('videos')
      .select('id, status, progress, error, clips_count, original_name, created_at')
      .eq('id', req.params.videoId)
      .eq('user_id', req.user.id)
      .single();

    // PGRST116 = zero (or multiple) rows — genuinely not this user's video.
    // Any other error (e.g. a missing column) must surface as a 500, never
    // silently masquerade as "not found".
    if (error && error.code === 'PGRST116') {
      return res.status(404).json({ error: 'Video not found' });
    }
    if (error) {
      console.error('[status] lookup failed:', error.message);
      return res.status(500).json({ error: `Status lookup failed: ${error.message}` });
    }

    res.json(video);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET clips for a video (with signed playback/download URLs)
router.get('/:videoId/clips', auth, async (req, res) => {
  try {
    const { data: video, error: videoErr } = await supabase
      .from('videos')
      .select('id, user_id')
      .eq('id', req.params.videoId)
      .eq('user_id', req.user.id)
      .single();

    if (videoErr && videoErr.code === 'PGRST116') return res.status(404).json({ error: 'Video not found' });
    if (videoErr) {
      console.error('[clips] lookup failed:', videoErr.message);
      return res.status(500).json({ error: `Video lookup failed: ${videoErr.message}` });
    }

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

// Admin: manually trigger monthly reset (clears current-period usage counters)
router.post('/admin/reset-monthly', async (req, res) => {
  const adminKey = req.headers['x-admin-key'];
  if (adminKey !== process.env.ADMIN_SECRET_KEY) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  const month = monthPeriod();
  const { error } = await supabase
    .from('usage')
    .delete()
    .or(`period.eq.${month},period.like.${month}-%`);

  if (error) return res.status(500).json({ error: error.message });
  res.json({ message: 'Monthly clips reset for all users' });
});

module.exports = router;
