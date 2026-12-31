const router = require('express').Router();
const auth = require('../middleware/auth');
const supabase = require('../config/supabase');
const { getPresignedDownloadUrl } = require('../services/storage');
const { mergeClipMetadata } = require('../services/clipMetadata');

// Get all clips for user
router.get('/', auth, async (req, res) => {
  try {
    const { data: clips } = await supabase
      .from('clips')
      .select('*')
      .eq('user_id', req.user.id)
      .order('created_at', { ascending: false });

    // Merge per-clip metadata: clips columns win when present, otherwise
    // videos.settings.clipMetadata (keyed by clip id) fills the gaps.
    const rows = clips || [];
    const videoIds = [...new Set(rows.map((c) => c.video_id).filter(Boolean))];
    const metaByVideo = {};
    if (videoIds.length) {
      const { data: videos } = await supabase.from('videos')
        .select('id, settings').in('id', videoIds).eq('user_id', req.user.id);
      for (const v of videos || []) metaByVideo[v.id] = v.settings?.clipMetadata || {};
    }
    res.json(rows.map((clip) => mergeClipMetadata(clip, metaByVideo[clip.video_id]?.[clip.id])));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get download URL for a clip
router.get('/:clipId/download', auth, async (req, res) => {
  try {
    const { data: clip } = await supabase
      .from('clips')
      .select('*')
      .eq('id', req.params.clipId)
      .eq('user_id', req.user.id)
      .single();

    if (!clip) {
      return res.status(404).json({ error: 'Clip not found' });
    }

    const downloadUrl = await getPresignedDownloadUrl(clip.file_key);
    res.json({ downloadUrl });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;