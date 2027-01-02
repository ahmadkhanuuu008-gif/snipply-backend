// Auto Edit: multi-agent edit for uploaded talking videos (48 caption styles).
// Reuses existing draft upload flow (POST /api/videos/upload-url -> PUT file),
// then POST /api/auto-edit/:videoId/process, poll status, download result.
const router = require('express').Router();
const auth = require('../middleware/auth');
const usageLimit = require('../middleware/usageLimit');
const turnstile = require('../middleware/turnstile');
const supabase = require('../config/supabase');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { getSignedUrl, uploadFile, downloadVideoFile } = require('../services/storage');
const { extractAudioWav, getVideoDuration } = require('../services/ffmpeg');
const { transcribeAudio } = require('../services/whisper');
const { sanitizeBrowserTranscript } = require('../services/browserTranscript');
const { renderAutoEdit } = require('../services/autoEdit');
const { wordsFromSegments } = require('../services/captions');
const { enrichClipMetadata } = require('../services/clipMetadata');
const { resolveAnyBangerStyle } = require('../services/captionBanger');
const { translateWhisperData, CAPTION_LANGUAGES } = require('../services/captionTranslate');
const { settingsWithJob, jobFromVideo, persistJob, errorInformation } = require('../services/jobRecord');
// Sanitize caption customize overrides (null/absent = exact style).
function pickCustomize(v) {
  if (!v || typeof v !== 'object') return {};
  const font = (x) => typeof x === 'string' ? x.replace(/[^A-Za-z0-9 _-]/g, '').trim().slice(0, 60) : '';
  const hex = (x) => typeof x === 'string' && /^#[0-9a-fA-F]{6}$/.test(x) ? x.toLowerCase() : null;
  const num = (x, lo, hi) => x == null || x === '' || !Number.isFinite(Number(x)) ? null
    : Math.min(hi, Math.max(lo, Number(x)));
  const bool = (x) => x == null ? null : !!x;
  return {
    primaryFont: font(v.primaryFont), secondaryFont: font(v.secondaryFont),
    textColor: hex(v.color ?? v.textColor), highlightColor: hex(v.highlightColor),
    fontWeight: v.bold == null ? '' : v.bold ? 'bold' : 'normal',
    captionItalic: bool(v.italic), captionUnderline: bool(v.underline),
    captionStroke: num(v.stroke, 0, 100), captionShadow: num(v.shadow, 0, 100),
    captionCase: ['asTyped', 'uppercase', 'lowercase'].includes(v.case) ? v.case : '',
    animation: typeof v.animation === 'string' ? v.animation.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) : '',
    captionLines: num(v.lines, 0, 3) || null,
    captionWordSpacing: num(v.wordSpacing, 0, 40) || 0,
    captionLineSpacing: num(v.lineSpacing, 60, 160) || 100,
    captionSize: num(v.size, 10, 40) || 20,
    captionEffect: ['none','pop','letter_pop','glow','fade_in','fade_out','flicker','glitter'].includes(v.effect) ? v.effect : 'none',
    captionBackground: ['box', 'word'].includes(v.background) ? v.background : null,
    captionOpacity: num(v.opacity, 0, 100) ?? 100,
    captionLanguage: CAPTION_LANGUAGES.includes(v.language) ? v.language : 'English',
  };
}
// Any of the 48 caption-studio styles; old 'lime-pop' id falls back to Blueberry.
const pickStyle = (v) => { const t = v && resolveAnyBangerStyle(String(v)); return t ? t.name : 'Blueberry'; };

const MAX_DURATION = 180; // 3 min cap keeps free Railway render feasible
let running = 0;
const queue = [];
function enqueue(job) {
  queue.push(job);
  const pump = async () => {
    if (running >= 1 || !queue.length) return;
    running++; const next = queue.shift();
    try { await next(); } catch (e) { console.error('[auto-edit]', e.message); }
    running--; pump();
  };
  pump();
}

async function download(url, dest) {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`Download failed (HTTP ${resp.status})`);
  fs.writeFileSync(dest, Buffer.from(await resp.arrayBuffer()));
}

async function processAutoEdit(video, userId, exportSize, captionStyle = 'Blueberry', customize = {}, motionGraphics = true, browserTranscript = null) {
  // Job record for this run; every status write carries it.
  let jobSettings = video.settings || {};
  let lastStage = 'queued';
  const generatedClipKeys = [];
  const setStatus = async (status, extra = {}) => {
    lastStage = status;
    const { settings: extraSettings, ...rest } = extra;
    const base = extraSettings ? { ...jobSettings, ...extraSettings } : jobSettings;
    const persisted = await persistJob(supabase, video.id, base, {
      status, generated_clip_storage_keys: [...generatedClipKeys],
    }, rest);
    jobSettings = persisted.settings;
    return persisted;
  };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'snipply-autoedit-'));
  try {
    await setStatus('uploading');
    const inputPath = path.join(tmpDir, 'input.bin');
    await downloadVideoFile(video.file_key, inputPath);
    const duration = await getVideoDuration(inputPath);
    if (!duration || duration < 1) throw new Error('Could not read this video. Upload an MP4/MOV talking video.');
    if (duration > MAX_DURATION) throw new Error(`Auto Edit supports videos up to ${MAX_DURATION / 60} minutes for now.`);
    await setStatus('transcribing');
    // Browser Whisper primary (unlimited/free), Groq fallback.
    let transcription = sanitizeBrowserTranscript(browserTranscript, duration);
    if (transcription) console.log(`[auto-edit] transcription source=browser-whisper words=${transcription.words.length}`);
    else {
      const wav = path.join(tmpDir, 'audio.wav');
      await extractAudioWav(inputPath, wav);
      transcription = await transcribeAudio(wav, { language: video.settings?.spokenLanguage });
      console.log('[auto-edit] transcription source=groq-fallback');
    }
    let words = (transcription.words || []).filter((w) => w.word && w.word.trim());
    if (!words.length && transcription.segments?.length) words = wordsFromSegments(transcription.segments);
    if (!words.length) throw new Error('No speech found. Auto Edit needs a talking video with clear voice.');
    // Caption language (incl. Hinglish Roman Hindi/Urdu): translated words
    // drive BOTH the live preview and the burned render.
    if (customize.captionLanguage && customize.captionLanguage !== 'English') {
      try {
        const t = await translateWhisperData({ words }, customize.captionLanguage);
        if (t.words && t.words.length) words = t.words;
      } catch (err) { console.log(`[auto-edit] translation failed, using original: ${err.message.slice(0, 100)}`); }
    }
    // Save transcript words so the live preview can sync real captions
    // to the user's video while the final render is still running.
    const previewWords = words.slice(0, 2000).map((w) => ({
      word: String(w.word).trim(),
      start: Math.round((w.start || 0) * 100) / 100,
      end: Math.round((w.end || 0) * 100) / 100,
    }));
    await setStatus('adding_captions', {
      settings: { ...(video.settings || {}), workflow: 'auto-edit', autoEditStyle: captionStyle,
        exportSize, autoEditWords: previewWords, autoEditDuration: duration },
    });
    const outPath = path.join(tmpDir, 'auto-edit.mp4');
    const plan = await renderAutoEdit({ inputPath, outputPath: outPath, words, duration, exportSize, tmpDir, captionStyle, customize,
      motionGraphics,
      onAgents: (agents) => setStatus('adding_captions', { settings: { ...(video.settings || {}), workflow: 'auto-edit', autoEditStyle: captionStyle, exportSize, autoEditAgents: agents } }) });
    console.log('[auto-edit] agents:', JSON.stringify(plan.agents));
    await setStatus('finishing');
    const fileKey = `clips/${userId}/${video.id}/auto-edit-${Date.now()}.mp4`;
    await uploadFile(fileKey, fs.createReadStream(outPath), 'video/mp4');
    // Sensible per-clip metadata (deterministic + one enrichment call,
    // never fails the edit; neutral score, not a fake precise number).
    const transcriptText = words.map((w) => w.word).join(' ');
    const [meta] = await enrichClipMetadata(
      [{ title: `${captionStyle} Auto Edit`, reason: transcriptText.slice(0, 200) }],
      [transcriptText],
    );
    const clipRow = {
      video_id: video.id, user_id: userId, title: meta.title, download_url: '',
      file_key: fileKey, start_time: 0, end_time: duration, virality_score: meta.score,
      duration, model: 'auto-edit',
    };
    let insertResult = await supabase.from('clips')
      .insert({ ...clipRow, description: meta.description, hashtags: meta.hashtags, tags: meta.tags })
      .select().single();
    if (insertResult.error && /description|hashtags|tags|schema cache|column/i.test(insertResult.error.message || '')) {
      insertResult = await supabase.from('clips').insert(clipRow).select().single();
    }
    if (insertResult.error) throw new Error(insertResult.error.message);
    generatedClipKeys.push(fileKey);
    const clipId = insertResult.data?.id;
    await require('../services/credits').burnCredits(userId, require('../services/credits').CREDIT_COSTS.autoEdit);
    await setStatus('completed', { clips_count: 1, error: null,
      settings: { ...(video.settings || {}), workflow: 'auto-edit', autoEditStyle: captionStyle, exportSize,
        clipMetadata: { ...(video.settings?.clipMetadata || {}), ...(clipId ? { [clipId]: meta } : {}), 0: meta } } });
  } catch (err) {
    try {
      await persistJob(supabase, video.id, jobSettings, {
        status: 'failed',
        generated_clip_storage_keys: [...generatedClipKeys],
        error_information: errorInformation(err, lastStage, jobSettings.job?.retry_counter),
      }, { error: err.message });
    } catch {}
    throw err;
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

router.post('/:videoId/process', auth, turnstile, usageLimit(3), async (req, res) => {
  try {
    const exportRaw = String(req.body?.exportSize || '720').toLowerCase().replace(/p$/, '');
    const exportSize = ['1080', '720', '480', '360'].includes(exportRaw) ? `${exportRaw}p` : '720p';
    const captionStyle = pickStyle(req.body && req.body.style);
    const customize = pickCustomize(req.body && req.body.customize);
    const motionGraphics = !(req.body && req.body.motionGraphics === false);
    const { data: video } = await supabase.from('videos').select('*')
      .eq('id', req.params.videoId).eq('user_id', req.user.id).single();
    if (!video || !video.file_key) return res.status(404).json({ error: 'Uploaded video not found' });
    const active = ['queued', 'processing', 'uploading', 'transcribing', 'finding_moments', 'cutting_clips', 'adding_captions', 'finishing'];
    if (active.includes(video.status)) return res.status(409).json({ error: 'This video is already being edited' });
    const isRetry = ['failed', 'completed'].includes(video.status);
    const config = { workflow: 'auto-edit', autoEditStyle: captionStyle, exportSize, customize, motionGraphics };
    const { settings: queuedSettings, job } = settingsWithJob(
      { ...(video.settings || {}), workflow: 'auto-edit', autoEditStyle: captionStyle, exportSize },
      { user_id: req.user.id, original_video_storage_key: video.file_key,
        processing_configuration: config, status: 'queued', incrementRetry: isRetry,
        generated_clip_storage_keys: isRetry ? [] : undefined, error_information: null });
    const { error: queueErr } = await persistJob(supabase, video.id, queuedSettings,
      { status: 'queued', error_information: null }, { error: null });
    if (queueErr) return res.status(500).json({ error: queueErr.message });
    enqueue(() => processAutoEdit({ ...video, settings: queuedSettings }, req.user.id, exportSize, captionStyle, customize, motionGraphics, req.body?.browserTranscript || null));
    res.json({ message: 'Auto Edit started', videoId: video.id, jobId: job.job_id, job, queued: queue.length });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/:videoId/status', auth, async (req, res) => {
  try {
    const { data: video } = await supabase.from('videos')
      .select('id, user_id, status, error, clips_count, original_name, created_at, settings, file_key')
      .eq('id', req.params.videoId).eq('user_id', req.user.id).single();
    if (!video) return res.status(404).json({ error: 'Video not found' });
    const { clipProgress } = require('../services/clipProgress');
    let downloadUrl = null;
    if (video.status === 'completed') {
      const { data: clips } = await supabase.from('clips').select('file_key, title, duration')
        .eq('video_id', video.id).eq('user_id', req.user.id)
        .order('created_at', { ascending: false }).limit(1);
      if (clips && clips[0]) { try { downloadUrl = await getSignedUrl(clips[0].file_key, 6 * 24 * 3600); } catch {} }
    }
    const { data: clipRows } = await supabase.from('clips').select('file_key')
      .eq('video_id', video.id).eq('user_id', req.user.id)
      .order('created_at', { ascending: true });
    const { settings, file_key, ...rest } = video;
    res.json({ ...rest, job: jobFromVideo(video, clipRows || []),
      progress: clipProgress(video.status), downloadUrl,
      words: settings?.autoEditWords || null,
      agents: settings?.autoEditAgents || null,
      duration: settings?.autoEditDuration || null });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

module.exports = router;
