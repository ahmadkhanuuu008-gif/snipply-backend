const { Worker } = require('bullmq');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const supabase = require('../config/supabase');
const { getPresignedDownloadUrl, deleteFile, uploadFile, downloadVideoFile } = require('../services/storage');
const { downloadYouTubeVideo, downloadYouTubeVideoDir } = require('../services/youtube');
const { extractAudioWav, getVideoDuration, makeClip } = require('../services/ffmpeg');
const { transcribeAudio } = require('../services/whisper');
const { sanitizeBrowserTranscript } = require('../services/browserTranscript');
const { findViralMoments, MOMENTS_MODEL: GEMINI_MODEL } = require('../services/gemini');
const { findViralMomentsOpenRouter } = require('../services/openrouter');
const { findViralMomentsGroq, GROQ_MODEL } = require('../services/groqMoments');
const { findViralMomentsXkiro, xkiroKeys, XKIRO_MODEL } = require('../services/xkiro');
const { buildAssFile, burnCaptions, wordsFromSegments } = require('../services/captions');
const { enforceClipConstraints, evenlySpacedClips, feasibleClipCount, snapToSpeech } = require('../services/clipSelection');
const { enrichClipMetadata, fallbackMetadata } = require('../services/clipMetadata');
const { validateSettings } = require('../services/settingsSchema');
const { resolveAutoHook } = require('../services/autoHook');
const { translateWhisperData } = require('../services/captionTranslate');
const https = require('https');
const { renderExtras } = require('../services/renderExtras');
const { settingsWithJob, persistJob, errorInformation } = require('../services/jobRecord');

const connection = {
  host: process.env.UPSTASH_REDIS_HOST,
  port: parseInt(process.env.UPSTASH_REDIS_PORT || '6379'),
  // ACL users require two-arg AUTH (`AUTH user pass`); absent username => single-arg (default user)
  username: process.env.UPSTASH_REDIS_USERNAME || undefined,
  password: process.env.UPSTASH_REDIS_PASSWORD,
  tls: {},
};

// Pipeline statuses the frontend maps to progress percentages
const ACTIVE_STATUSES = ['queued', 'processing', 'uploading', 'transcribing', 'finding_moments', 'cutting_clips', 'adding_captions'];

const LENGTH_SECONDS = { '30': 30, '60': 60, '90': 90 };

// Map internal errors to user-friendly messages
function friendlyError(err) {
  const msg = (err && err.message) || String(err);
  if (/FFmpeg failed/i.test(msg)) return 'Video processing failed. The file may be corrupted or use an unsupported format. Please try a different video.';
  if (/No clips from Groq moments|No clips from Gemini/i.test(msg)) return 'Could not find any good moments in this video. Try a longer video or adjust your content focus.';
  if (/Captions are on but|Could not burn captions|no caption events/i.test(msg)) return msg.slice(0, 500);
  if (/Transcription failed|whisper/i.test(msg)) return 'Could not transcribe the audio. The video may have no speech or unsupported audio.';
  if (/Download failed|downloadYouTube/i.test(msg)) return 'Could not download the video. Please check the link and try again.';
  if (/Music download|music/i.test(msg) && /fail|error/i.test(msg)) return 'Could not download the music file. Please check the link.';
  if (/Upload failed|upload/i.test(msg)) return 'Upload failed. Please check your connection and try again.';
  if (/rate limit|429/i.test(msg)) return 'Too many requests. Please wait a moment and try again.';
  return msg.slice(0, 2000);
}

// ── Core pipeline (shared by BullMQ worker and inline fallback) ───────────────
async function processVideoJob(data) {
  const { videoId, userId, fileKey } = data;
  const tmpDir = path.join(require('os').tmpdir(), `snipply-${uuidv4()}`);
  // Job record state for this run (unique job ID, retry counter, generated
  // clip storage keys, error information) — persisted at every stage.
  let jobSettings = data.settings || {};
  let lastStage = 'queued';
  const generatedClipKeys = [];

  try {
    fs.mkdirSync(tmpDir, { recursive: true });

    // 0. Load Clip Settings (DB record wins over job payload)
    let settings = {};
    try {
      const { data: row } = await supabase
        .from('videos')
        .select('settings, youtube_url, user_id, file_key')
        .eq('id', videoId)
        .single();
      settings = { ...(row?.settings || {}), ...(data.settings || {}) };
      if (!data.fileKey && row?.file_key) data.fileKey = row.file_key;
      if (!data.youtubeUrl && row?.youtube_url) data.youtubeUrl = row.youtube_url;
    } catch {
      settings = data.settings || {};
    }

    // Validate/normalize in the worker too (jobs may carry legacy settings).
    // Unknown saved keys (autoEditWords, clipMetadata, sourceClipId...) are
    // preserved underneath; validated values win for known keys.
    const validatedSettings = validateSettings(settings);
    settings = validatedSettings.ok
      ? { ...settings, ...validatedSettings.settings }
      : { ...validateSettings({}).settings, ...settings };
    if (!validatedSettings.ok) console.log(`[worker] settings normalized with defaults: ${validatedSettings.errors.join('; ')}`);

    const aspectRatio = settings.aspectRatio || '9:16';
    const exportSize = settings.exportSize || '1080';
    const captionOnly = settings.workflow === 'captions';
    const captionsEnabled = captionOnly || settings.captionsEnabled !== false;
    const clipCountLimit = /^\d+$/.test(String(settings.clipCount || '')) ? Number(settings.clipCount) : 5;
    const fallbackLength = LENGTH_SECONDS[String(settings.clipLength || '')]
      || (/^\d+$/.test(String(settings.clipLength || '')) ? Number(settings.clipLength) : 45);

    // Ensure the job record exists with every field before processing.
    {
      const built = settingsWithJob(settings, {
        job_id: data.jobId || settings.job?.job_id,
        user_id: userId,
        original_video_storage_key: data.fileKey || fileKey || null,
        processing_configuration: settings,
        status: 'queued',
        retry_counter: Number.isFinite(data.retryCounter)
          ? data.retryCounter : settings.job?.retry_counter,
        error_information: null,
      });
      settings = built.settings;
      jobSettings = settings;
      data.jobId = built.job.job_id;
      data.retryCounter = built.job.retry_counter;
    }
    const setStatus = async (status, patch = {}) => {
      lastStage = status;
      try {
        const persisted = await persistJob(supabase, videoId, settings, {
          status,
          generated_clip_storage_keys: [...generatedClipKeys],
          ...patch,
        });
        settings = persisted.settings;
        jobSettings = settings;
        if (persisted.error) throw persisted.error;
      } catch (err) {
        console.log(`[worker] status update to ${status} failed: ${err.message}`);
      }
    };

    // 1. status → uploading
    await setStatus('uploading');

    // 2. Download video
    let videoPath = null;
    if (data.youtubeUrl) {
      const dir = await downloadYouTubeVideoDir(data.youtubeUrl, tmpDir);
      const f = fs.readdirSync(dir).find((x) => /^video\.\w+$/.test(x) && !x.includes('.part'));
      if (!f) throw new Error('Download finished but no video file found');
      videoPath = path.join(dir, f);
    } else {
      videoPath = path.join(tmpDir, 'original.bin');
      // Reassembles split part-objects when the upload exceeded Supabase's
      // 50MB per-object cap; plain single-object download otherwise.
      await downloadVideoFile(fileKey, videoPath);
    }
    console.log(`[worker] downloaded video for job ${videoId}`);
    let musicPath = null;
    if (settings.musicEnabled) {
      const prefix = `music/${userId}/${videoId}/`;
      if (typeof settings.musicFileKey !== 'string' || !settings.musicFileKey.startsWith(prefix)) {
        throw new Error('Choose a music file before processing.');
      }
      musicPath = path.join(tmpDir, 'music-input');
      await downloadFile(await getPresignedDownloadUrl(settings.musicFileKey), musicPath);
    }

    // 3. Duration
    let duration = NaN;
    try {
      duration = await getVideoDuration(videoPath);
    } catch {}
    if (!duration || !isFinite(duration) || duration <= 0) {
      if (captionOnly) throw new Error('Could not read the video duration.');
      duration = 180;
    }
    console.log(`[worker] duration=${duration.toFixed(1)}s`);

    // 4. Extract audio + transcribe. Captions ON means a real transcript is
    // required: failing here is honest, shipping uncaptioned is not.
    await setStatus('transcribing');
    let transcription = null;
    let transcript = '';
    try {
      // PRIMARY: Browser Whisper transcript from the user's device
      // (unlimited/free). FALLBACK: Groq Whisper (YouTube links, library
      // clips, or any browser failure) — never the other way round.
      transcription = sanitizeBrowserTranscript(settings.browserTranscript, duration);
      if (transcription) {
        console.log(`[worker] transcription source=browser-whisper words=${transcription.words.length}`);
      } else {
        const audioPath = path.join(tmpDir, 'audio.wav');
        await extractAudioWav(videoPath, audioPath);
        transcription = await transcribeAudio(audioPath, { language: settings.spokenLanguage });
        console.log('[worker] transcription source=groq-fallback');
      }
      // Segment -> word fallback when Whisper returns no word timestamps.
      if ((!transcription.words || !transcription.words.length) && transcription.segments?.length) {
        transcription.words = wordsFromSegments(transcription.segments);
      }
      transcript = transcription?.text
        || (transcription?.segments || []).map((seg) => seg.text || '').join(' ').trim()
        || (transcription?.words || []).map((w) => w.word).join(' ');
      // Subtitle correction (text only; Browser Whisper word timestamps
      // untouched, so burned captions stay in sync).
      transcript = require('../services/modelRouting').correctSubtitleText(transcript);
      console.log(`[worker] transcript len=${transcript.length} words=${(transcription?.words || []).length}`);
    } catch (err) {
      if (captionsEnabled) {
        throw new Error(`Captions are on but transcription failed (${err.message}). Retry, or turn captions off to clip without them.`);
      }
      console.log(`[worker] transcription failed (captions off, proceeding): ${err.message}`);
    }
    if (captionsEnabled && !transcript.trim() && !(transcription?.words || []).length) {
      throw new Error('Captions are on but no speech was detected in this video. Retry with a talking video, or turn captions off.');
    }

    let moments = [];
    let usedModel = 'none';
    if (captionOnly) {
      if (!transcript.trim()) throw new Error('No speech was detected in this video.');
      moments = [{ start: 0, end: duration, title: settings.projectName || 'Captioned video' }];
      usedModel = 'captions';
    } else {
    // 5. Find viral moments: Gemini → DeepSeek (OpenRouter) → Kimi (OpenRouter) → Groq
    // Each step has a ~10s hard timeout so a slow/dead free model won't stall the job.
    await setStatus('finding_moments');

    // Step 1: Xkiro free models + Gemini race in parallel (first good wins);
    // fallback chain below unchanged (OpenRouter -> Groq).
    try {
      const racers = [findViralMoments(transcript, duration, settings).then((res) => ({ res, model: GEMINI_MODEL }))];
      if (xkiroKeys().length) racers.push(findViralMomentsXkiro(transcript, duration, settings).then((res) => ({ res, model: res.model || XKIRO_MODEL() })));
      const { res, model } = await Promise.any(racers);
      moments = res.clips;
      usedModel = model;
      console.log(`[worker] ${usedModel} moments: ${moments.length}`);
    } catch (err1) {
      console.log(`[worker] ${GEMINI_MODEL} failed: ${err1.message.slice(0, 140)}`);

      // Step 2: DeepSeek via OpenRouter (free)
      try {
        const res = await findViralMomentsOpenRouter(
          process.env.OPENROUTER_API_KEY,
          'deepseek/deepseek-chat:free',
          transcript, duration, settings
        );
        moments = res.clips;
        usedModel = 'deepseek/deepseek-chat:free';
        console.log(`[worker] ${usedModel} moments: ${moments.length}`);
      } catch (err2) {
        console.log(`[worker] ${err2.message.slice(0, 140)}`);

        // Step 3: Kimi via OpenRouter (free)
        try {
          const res = await findViralMomentsOpenRouter(
            process.env.OPENROUTER_API_KEY,
            'moonshotai/kimi-k2:free',
            transcript, duration, settings
          );
          moments = res.clips;
          usedModel = 'moonshotai/kimi-k2:free';
          console.log(`[worker] ${usedModel} moments: ${moments.length}`);
        } catch (err3) {
          console.log(`[worker] ${err3.message.slice(0, 140)}`);

          // Step 4: Groq (final fallback)
          try {
            const res = await findViralMomentsGroq(transcript, duration, settings);
            moments = res.clips;
            usedModel = GROQ_MODEL;
            console.log(`[worker] ${usedModel} moments: ${moments.length}`);
          } catch (err4) {
            console.log(`[worker] ${GROQ_MODEL} failed: ${err4.message.slice(0, 140)} — fallback evenly spaced`);
            moments = evenlySpacedClips(duration, fallbackLength, clipCountLimit).map((c, i) => ({
              ...c,
              title: `Highlight ${i + 1}`,
            }));
            usedModel = 'evenly-spaced-fallback';
          }
        }
      }
    }

    // Re-check overlap/bounds AFTER exact count+length enforcement:
    // highest score wins, count capped at what fits without overlap
    // (5 x 45s from 60s => 1 clip). Never fabricate overlapping clips.
    const exactLength = settings.clipLengthMode === 'exact' && settings.clipLength !== 'auto' ? fallbackLength : null;
    if (exactLength && exactLength > duration) {
      throw new Error(`This video (${Math.round(duration)}s) is shorter than the chosen ${exactLength}s clip length. Choose a shorter clip length.`);
    }
    if (!exactLength) moments = snapToSpeech(moments, transcription?.segments || [], duration);
    moments = enforceClipConstraints(moments, duration, settings);
    // Exact count requested but AI found fewer: top up ONLY from unused
    // gaps that fit a full clip without overlapping an AI-chosen moment.
    if (/^\d+$/.test(String(settings.clipCount || ''))) {
      const target = Math.min(Number(settings.clipCount), feasibleClipCount(duration, settings));
      const topUpLength = exactLength || Math.min(20 + moments.length * 4, duration); // variable, gap-fitted below
      let guard = 0;
      while (moments.length < target && guard++ < 20) {
        const sorted = [...moments].sort((a, b) => a.start - b.start);
        let placed = null;
        let cursor = 0;
        for (const m of [...sorted, { start: duration, end: duration }]) {
          const gapLen = Math.min(m.start - cursor, exactLength || topUpLength + 8); if (m.start - cursor >= (exactLength || 15)) { placed = { start: cursor, end: cursor + gapLen }; break; }
          cursor = Math.max(cursor, m.end);
        }
        if (!placed) break;
        moments.push({ ...placed, title: `Highlight ${moments.length + 1}` });
        moments = enforceClipConstraints(moments, duration, settings);
      }
    }
    if (moments.length === 0) {
      moments = [{ start: 0, end: Math.min(duration, fallbackLength), title: 'Highlight 1' }];
    }
    }
    // Per-clip metadata: one metadata-agent enrichment call for the batch,
    // deterministic fallback underneath — metadata never fails a clip.
    {
      const snippets = moments.map((m) => (transcription?.words || [])
        .filter((w) => w.end > m.start && w.start < m.end).map((w) => w.word).join(' ')
        || transcript.slice(0, 400));
      moments = captionOnly
        ? moments.map((m, i) => ({ ...m, ...fallbackMetadata(m, snippets[i]) }))
        : await enrichClipMetadata(moments, snippets);
    }
    console.log(`[worker] final moments: ${moments.length} (ratio=${aspectRatio}, size=${exportSize}, captions=${captionsEnabled})`);

    // 6a. Cut every clip to the chosen aspect ratio
    await setStatus('cutting_clips');
    const rawClips = [];
    for (let i = 0; i < moments.length; i++) {
      const moment = moments[i];
      const rawPath = path.join(tmpDir, `raw-${i}.mp4`);

      if (!fs.existsSync(videoPath)) throw new Error('Input video file missing before clip cutting');
      await makeClip(videoPath, moment.start, moment.end, rawPath, aspectRatio, exportSize, { intermediate: captionsEnabled }); // MediaPipe face tracking automatic, no toggle
      rawClips.push(rawPath);
      console.log(`[worker] clip ${i + 1}/${moments.length} cut`);
    }

    // 6b. Burn captions (when enabled + we have timing) and upload
    await setStatus(captionsEnabled && transcription ? 'adding_captions' : 'finishing');
    const captionStyle = {
      textColor: settings.textColor,
      highlightColor: settings.highlightColor,
      font: settings.font,
      captionSize: settings.captionSize,
      captionOpacity: settings.captionOpacity,
      aspectRatio,
      captionStyle: settings.captionStyle,
      captionPosition: settings.captionPosition
        || (settings.captionX != null && settings.captionY != null
          ? { x: settings.captionX, y: settings.captionY } : undefined),
      captionShadow: settings.captionShadow,
      captionLines: settings.captionLines,
      captionStroke: settings.captionStroke,
      captionItalic: settings.captionItalic,
      captionUnderline: settings.captionUnderline,
      fontWeight: settings.fontWeight,
      captionCase: settings.captionCase,
      animation: settings.animation,
      primaryFont: settings.primaryFont,
      secondaryFont: settings.secondaryFont,
      captionWordSpacing: settings.captionWordSpacing,
      captionLineSpacing: settings.captionLineSpacing,
      captionEffect: settings.captionEffect,
      captionBackground: settings.captionBackground,
    };
    // Caption translation (once per job, not per clip) + auto hook base.
    let captionData = transcription;
    // Caption language by name (picker) or written-language code (clipping
    // flow), incl. Hinglish = Hindi/Urdu speech in Roman letters.
    const writtenNames = { hinglish: 'Hinglish', hi: 'Hindi', ur: 'Urdu', es: 'Spanish', fr: 'French',
      de: 'German', pt: 'Portuguese', it: 'Italian', nl: 'Dutch', ru: 'Russian', ar: 'Arabic',
      ja: 'Japanese', ko: 'Korean', zh: 'Chinese', en: 'English' };
    const captionLang = (settings.captionLanguage && settings.captionLanguage !== 'English')
      ? settings.captionLanguage
      : (settings.writtenLanguage ? writtenNames[settings.writtenLanguage] : null);
    if (captionsEnabled && transcription && captionLang && captionLang !== 'English') {
      try { captionData = await translateWhisperData(transcription, captionLang); }
      catch (err) { console.log(`[worker] caption translation failed, using original: ${err.message.slice(0, 100)}`); }
    }

    const createdClips = [];
    const clipMetadataById = {};
    // Reclaim heap high-water from earlier stages before the memory-heaviest
    // part (per-clip final render) — container limit is 512MB total.
    if (global.gc) { try { global.gc(); } catch {} }
    for (let i = 0; i < moments.length; i++) {
      const moment = moments[i];
      const rawPath = rawClips[i];
      const assPath = path.join(tmpDir, `caps-${i}.ass`);
      const finalPath = path.join(tmpDir, `final-${i}.mp4`);

      let captioned = false;
      if (captionsEnabled) {
        // Captions explicitly ON: no ASS events or a failed burn fails the
        // job with a clear error instead of silently shipping uncaptioned.
        // (Captions explicitly OFF skips this whole block and is fine.)
        const clipTranscript = (transcription?.words || [])
          .filter((w) => w.end > moment.start && w.start < moment.end)
          .map((w) => w.word).join(' ');
        const autoHook = settings.autoHookEnabled
          ? await resolveAutoHook(settings, clipTranscript).catch(() => null) : null;
        if (!buildAssFile(assPath, captionData, moment.start, moment.end, { ...captionStyle, autoHook })) {
          throw new Error(`Captions are on but no caption events were found for clip ${i + 1} (${moment.start.toFixed(1)}s-${moment.end.toFixed(1)}s). The moment may have no speech — retry, or turn captions off.`);
        }
        try {
          await burnCaptions(rawPath, assPath, finalPath);
        } catch (err) {
          throw new Error(`Could not burn captions for clip ${i + 1}: ${String(err.message || err).slice(0, 300)}`);
        }
        captioned = fs.existsSync(finalPath) && fs.statSync(finalPath).size > 10000;
        if (!captioned) throw new Error(`Could not burn captions for clip ${i + 1}: render produced no output. Please retry.`);
      }
      if (!captioned) fs.renameSync(rawPath, finalPath);
      const decorated = path.join(tmpDir, `decorated-${i}.mp4`);
      if (await renderExtras(finalPath, decorated, settings, moment.end - moment.start, tmpDir, musicPath)) {
        fs.unlinkSync(finalPath);
        fs.renameSync(decorated, finalPath);
      }
      console.log(`[worker] clip ${i + 1}/${moments.length} ready (captions=${captioned})`);

      // Upload to Supabase Storage — stream from disk (a 1080x1920 clip buffer
      // is 25-40MB; holding it on the heap is what OOM-kills us at 512MB)
      const clipFileName = `clips/${userId}/${videoId}/clip-${i + 1}-${Date.now()}.mp4`;
      await uploadFile(clipFileName, fs.createReadStream(finalPath), 'video/mp4');

      const clipRow = {
        video_id: videoId,
        user_id: userId,
        download_url: '',
        file_key: clipFileName,
        title: moment.title || `Clip ${i + 1}`,
        start_time: Math.round((moment.start || 0) * 10) / 10,
        end_time: Math.round((moment.end || (moment.start + fallbackLength)) * 10) / 10,
        virality_score: Math.round(Number(moment.score) > 0 ? Number(moment.score) : require('../services/clipMetadata').signalScore(moment, moment.transcriptSnippet || '')),
        duration: Math.round((moment.end - moment.start) * 10) / 10,
        model: usedModel,
      };
      const meta = fallbackMetadata(moment);
      // Prefer real metadata columns; if the migration has not run yet the
      // insert retries without them and settings.clipMetadata carries it.
      let insertResult = await supabase.from('clips')
        .insert({ ...clipRow, description: meta.description, hashtags: meta.hashtags, tags: meta.tags })
        .select().single();
      if (insertResult.error && /description|hashtags|tags|schema cache|column/i.test(insertResult.error.message || '')) {
        insertResult = await supabase.from('clips').insert(clipRow).select().single();
      }
      const { data: clip, error: clipErr } = insertResult;
      if (clipErr) throw new Error(`Clip DB insert failed: ${clipErr.message}`);
      generatedClipKeys.push(clipFileName);
      clipMetadataById[clip.id] = meta;
      clipMetadataById[String(i)] = meta;
      createdClips.push(clip);
    }

    // 7. Burn credits for this successful run (clipping 6 / captions 3)
    const { burnCredits, costForWorkflow } = require('../services/credits');
    await burnCredits(userId, costForWorkflow(settings.workflow));

    // 8. Delete original upload from storage (uploaded files only) — never
    // a reused library clip source (sourceClipId / clips/ file_key).
    const reusesLibraryClip = Boolean(settings.sourceClipId)
      || (typeof fileKey === 'string' && fileKey.startsWith('clips/'));
    if (!data.youtubeUrl && fileKey && !reusesLibraryClip) {
      try { await deleteFile(fileKey); } catch {}
    }

    // 9. Mark done, persisting per-clip metadata in settings.clipMetadata
    // (live-compatible storage; clips APIs merge it under any columns).
    let currentSettings = settings;
    try {
      const { data: rowNow } = await supabase.from('videos').select('settings').eq('id', videoId).single();
      if (rowNow?.settings) currentSettings = rowNow.settings;
    } catch {}
    const finalSettings = { ...currentSettings, job: settings.job,
      clipMetadata: { ...(currentSettings.clipMetadata || {}), ...clipMetadataById } };
    const done = await persistJob(supabase, videoId, finalSettings, {
      status: 'completed',
      generated_clip_storage_keys: [...generatedClipKeys],
      error_information: null,
    }, { clips_count: createdClips.length, error: null });
    if (done.error) throw done.error;

    console.log(`[worker] job ${data.jobId} (video ${videoId}) done — ${createdClips.length} clips`);
    return { success: true, jobId: data.jobId, retryCounter: data.retryCounter,
      generatedClipStorageKeys: [...generatedClipKeys], clipsCreated: createdClips.length };
  } catch (err) {
    const errMsg = friendlyError(err);
    console.error(`[worker] job ${data.jobId || videoId} FAILED at ${lastStage}:`, errMsg);
    try {
      await persistJob(supabase, videoId, jobSettings, {
        job_id: data.jobId || undefined,
        user_id: userId,
        original_video_storage_key: data.fileKey || fileKey || null,
        status: 'failed',
        generated_clip_storage_keys: [...generatedClipKeys],
        error_information: errorInformation(errMsg, lastStage, data.retryCounter),
      }, { error: errMsg.slice(0, 20000) });
    } catch {}
    throw err;
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    // Return freed heap pages to the OS so the next job starts from a low baseline
    if (global.gc) { try { global.gc(); } catch {} }
  }
}

// ── BullMQ worker (starts on require, same as a separate worker script) ───────
let worker = null;
if (connection.host && connection.password && process.env.REDIS_ENABLED === 'true') {
  worker = new Worker('video-processing', async (job) => processVideoJob({
    ...job.data,
    retryCounter: (Number.isFinite(job.data.retryCounter) ? job.data.retryCounter : 0) + (job.attemptsMade || 0),
  }), {
    connection,
    concurrency: 1,
  });
  worker.on('completed', (job) => console.log(`[bullmq] job ${job.id} completed`));
  worker.on('failed', (job, err) => console.log(`[bullmq] job ${job?.id} failed: ${err.message}`));
} else {
  console.warn('[bullmq] Redis polling disabled (REDIS_ENABLED!=true) — inline processing only');
}

// Helper: download a file over HTTPS (supports redirects)
function downloadFile(url, dest) {
  return new Promise((resolve, reject) => {
    const fetchUrl = (u, redirects) => {
      if (redirects > 5) return reject(new Error('Too many redirects'));
      const req = https.get(u, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return fetchUrl(res.headers.location, redirects + 1);
        }
        if (res.statusCode >= 400) { res.resume(); return reject(new Error(`HTTP ${res.statusCode}`)); }
        const file = fs.createWriteStream(dest);
        res.pipe(file);
        file.on('finish', () => file.close(resolve));
      });
      req.on('error', reject);
    };
    fetchUrl(url, 0);
  });
}

module.exports = { worker, processVideoJob, ACTIVE_STATUSES, evenlySpacedClips };
