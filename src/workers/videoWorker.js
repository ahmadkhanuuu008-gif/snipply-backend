const { Worker } = require('bullmq');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const supabase = require('../config/supabase');
const { getPresignedDownloadUrl, deleteFile, uploadFile } = require('../services/storage');
const { downloadYouTubeVideoDir } = require('../services/youtube');
const { extractAudioWav, getVideoDuration, getVideoInfo, makeClip, cutSegment, getAspectDimensions } = require('../services/ffmpeg');
const { transcribeAudio } = require('../services/whisper');
const { findViralMoments } = require('../services/gemini');
const { findViralMomentsGroq } = require('../services/groqMoments');
const { buildAssFile, groupWords } = require('../services/captions');
const { resolveCaptionStyle } = require('../services/captionStyles');
const { createProgressReporter, ACTIVE_STATUSES } = require('../services/progress');
const { validateSettings } = require('../services/settingsSchema');
const { validateVideoFile } = require('../services/uploadValidation');
const { trackFaces, buildReframeChain } = require('../services/reframe');
const { renderFinal, appendEndCard } = require('../services/extras');
const { translateLines } = require('../services/translate');
const https = require('https');

const connection = {
  host: process.env.UPSTASH_REDIS_HOST,
  port: parseInt(process.env.UPSTASH_REDIS_PORT || '6379'),
  // ACL users require two-arg AUTH (`AUTH user pass`); absent username => single-arg (default user)
  username: process.env.UPSTASH_REDIS_USERNAME || undefined,
  password: process.env.UPSTASH_REDIS_PASSWORD,
  tls: {},
};

const LENGTH_SECONDS = { '30': 30, '60': 60, '90': 90 };

const MIME_EXT = {
  'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
  'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/ogg': 'ogg', 'audio/flac': 'flac',
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm',
};

// ── Core pipeline (shared by BullMQ worker and inline fallback) ───────────────
async function processVideoJob(data) {
  const { videoId, userId, fileKey } = data;
  const tmpDir = path.join(require('os').tmpdir(), `snipply-${uuidv4()}`);
  const progress = createProgressReporter(supabase, videoId, console);

  try {
    fs.mkdirSync(tmpDir, { recursive: true });

    // 0. Load Clip Settings (DB record wins over job payload), validate → normalized
    let raw = {};
    try {
      const { data: row } = await supabase
        .from('videos')
        .select('settings, youtube_url')
        .eq('id', videoId)
        .single();
      raw = { ...(row?.settings || {}), ...(data.settings || {}) };
      if (!data.youtubeUrl && row?.youtube_url) data.youtubeUrl = row.youtube_url;
    } catch {
      raw = data.settings || {};
    }
    const validated = validateSettings(raw);
    if (!validated.ok) console.log(`[worker] settings had errors (defaults applied): ${validated.errors.join('; ')}`);
    const settings = validated.ok ? validated.settings : validateSettings({}).settings;

    const aspectRatio = settings.aspectRatio || '9:16';
    const exportSize = !settings.exportSize || settings.exportSize === 'auto' ? '1080' : settings.exportSize;
    const captionsEnabled = settings.captionsEnabled !== false;
    const followFace = settings.followFace !== false;
    const clipCountLimit = /^\d+$/.test(String(settings.clipCount || '')) ? Number(settings.clipCount) : 5;
    const fallbackLength = LENGTH_SECONDS[String(settings.clipLength || '')] || 45;

    // 1. status → uploading (real percent starts here)
    await progress.stage('uploading');

    // 2. Download video
    let videoPath = null;
    if (data.youtubeUrl) {
      const dir = await downloadYouTubeVideoDir(data.youtubeUrl, tmpDir);
      const f = fs.readdirSync(dir).find((x) => /^video\.\w+$/.test(x) && !x.includes('.part'));
      if (!f) throw new Error('Download finished but no video file found');
      videoPath = path.join(dir, f);
    } else {
      const downloadUrl = await getPresignedDownloadUrl(fileKey);
      videoPath = path.join(tmpDir, 'original.bin');
      await downloadFile(downloadUrl, videoPath);
      // Uploads must be real videos — magic-byte check before any processing
      const sniffed = validateVideoFile(videoPath);
      if (!sniffed.ok) throw new Error(sniffed.error);
    }
    await progress.fraction(1);
    console.log(`[worker] downloaded video for job ${videoId}`);

    // 3. Probe duration + dimensions/fps (needed for face-crop math)
    let duration = NaN;
    try { duration = await getVideoDuration(videoPath); } catch {}
    if (!duration || !isFinite(duration) || duration <= 0) duration = 180;
    let info = { width: 1920, height: 1080, fps: 30 };
    try { info = await getVideoInfo(videoPath); } catch {}
    console.log(`[worker] duration=${duration.toFixed(1)}s ${info.width}x${info.height}@${info.fps.toFixed(2)}fps`);

    // 4. Extract audio + transcribe (spoken language feeds Whisper)
    await progress.stage('transcribing');
    let transcription = null;
    let transcript = '';
    try {
      const audioPath = path.join(tmpDir, 'audio.wav');
      await extractAudioWav(videoPath, audioPath);
      const langOpts = settings.spokenLanguage && settings.spokenLanguage !== 'auto'
        ? { language: settings.spokenLanguage }
        : {};
      transcription = await transcribeAudio(audioPath, langOpts);
      transcript = transcription?.text || '';
      console.log(`[worker] transcript len=${transcript.length}`);
    } catch (err) {
      console.log(`[worker] transcription failed (will proceed without captions): ${err.message}`);
    }

    // 5. Translation (written language) + find viral moments
    await progress.stage('finding_moments', 0);
    let translations = null;
    if (captionsEnabled && transcription?.words?.length && settings.writtenLanguage) {
      try {
        const tpl = resolveCaptionStyle(settings.captionStyle);
        const lines = groupWords(transcription.words, tpl ? tpl.per : 4, tpl && tpl.per > 4 ? 42 : 18)
          .map((l) => l.map((w) => w.word).join(' '));
        const uniq = [...new Set(lines)];
        const translated = await translateLines(uniq, settings.writtenLanguage, {
          spokenLanguage: settings.spokenLanguage,
        });
        translations = Object.fromEntries(uniq.map((t, i) => [t, translated[i]]));
        console.log(`[worker] translated ${uniq.length} caption lines → ${settings.writtenLanguage}`);
      } catch (err) {
        console.log(`[worker] translation failed (captions stay in source language): ${err.message}`);
      }
    }
    await progress.fraction(0.4);

    let moments = [];
    try {
      const res = await findViralMomentsGroq(transcript, duration, settings);
      moments = res.clips;
      console.log(`[worker] Groq moments: ${moments.length}`);
    } catch (err1) {
      console.log(`[worker] Groq failed: ${err1.message.slice(0, 140)}`);
      try {
        const res = await findViralMoments(transcript, duration, settings);
        moments = res.clips;
        console.log(`[worker] Gemini moments: ${moments.length}`);
      } catch (err2) {
        console.log(`[worker] Gemini failed: ${err2.message.slice(0, 140)} — fallback evenly spaced`);
        moments = evenlySpacedClips(duration, fallbackLength, clipCountLimit).map((c, i) => ({
          ...c,
          title: `Highlight ${i + 1}`,
          score: 70,
        }));
      }
    }

    // Normalize: clamp, sort, de-overlap, enforce chosen clip length + count
    moments = moments
      .map((m) => ({
        ...m,
        start: Math.max(0, Number(m.start) || 0),
        end: Math.min(duration, Number(m.end) || duration),
      }))
      .filter((m) => m.end - m.start >= 5)
      .sort((a, b) => a.start - b.start);
    const deduped = [];
    for (const m of moments) {
      const last = deduped[deduped.length - 1];
      if (last && m.start < last.end) continue; // overlapping → skip
      deduped.push(m);
    }
    moments = deduped;
    if (settings.clipLength !== 'auto') {
      const L = LENGTH_SECONDS[String(settings.clipLength)] || fallbackLength;
      moments = moments
        .map((m) => ({ ...m, end: Math.min(duration, m.start + L) }))
        .filter((m) => m.end - m.start >= 5);
    }
    moments = moments.slice(0, clipCountLimit);
    if (moments.length === 0) {
      moments = [{ start: 0, end: Math.min(duration, fallbackLength), title: 'Highlight 1', score: 70 }];
    }
    await progress.fraction(1);
    console.log(`[worker] final moments: ${moments.length} (ratio=${aspectRatio}, size=${exportSize}, captions=${captionsEnabled}, followFace=${followFace})`);

    // 6. CUT — to the chosen aspect (followFace defers the crop to the reframe stage)
    await progress.stage('cutting_clips');
    const segPaths = [];
    for (let i = 0; i < moments.length; i++) {
      const moment = moments[i];
      const segPath = path.join(tmpDir, `seg-${i}.mp4`);
      if (!fs.existsSync(videoPath)) throw new Error('Input video file missing before clip cutting');
      if (followFace) {
        await cutSegment(videoPath, moment.start, moment.end, segPath, { cwd: tmpDir });
      } else {
        await makeClip(videoPath, moment.start, moment.end, segPath, aspectRatio, exportSize, { cwd: tmpDir });
      }
      segPaths.push(segPath);
      await progress.item(i, moments.length);
      console.log(`[worker] clip ${i + 1}/${moments.length} cut`);
    }

    // 7. REFRAME — face-tracked crop gluing to the speaker (followFace only)
    await progress.stage('reframing');
    const framedPaths = [];
    for (let i = 0; i < moments.length; i++) {
      const moment = moments[i];
      const outPath = path.join(tmpDir, `frame-${i}.mp4`);
      if (followFace) {
        let track = null;
        try {
          track = await trackFaces(videoPath, moment.start, moment.end, tmpDir);
        } catch {}
        const chain = await buildReframeChain({
          ratio: aspectRatio, exportSize, followFace: true, track,
          iw: info.width, ih: info.height, fps: info.fps, start: moment.start,
        });
        await makeClip(segPaths[i], 0, moment.end - moment.start, outPath, aspectRatio, exportSize, {
          preFilter: chain, cwd: tmpDir,
        });
      } else {
        fs.copyFileSync(segPaths[i], outPath); // already reframed during cutting
      }
      framedPaths.push(outPath);
      await progress.item(i, moments.length);
    }

    // 8. CAPTIONS — build .ass per clip (translations already applied)
    await progress.stage('adding_captions');
    const captionStyle = {
      textColor: settings.textColor,
      highlightColor: settings.highlightColor,
      highlight2Color: settings.highlight2Color,
      font: settings.font,
      captionSize: settings.captionSize,
      captionOpacity: settings.captionOpacity,
      captionShadow: settings.captionShadow,
      captionX: settings.captionX,
      captionY: settings.captionY,
      captionBackground: settings.captionBackground,
      captionEffect: settings.captionEffect,
      aspectRatio,
      exportSize,
      captionStyle: settings.captionStyle,
      translations,
    };
    const assPaths = [];
    for (let i = 0; i < moments.length; i++) {
      let assPath = null;
      if (captionsEnabled && transcription) {
        try {
          assPath = buildAssFile(
            path.join(tmpDir, `caps-${i}.ass`),
            transcription, moments[i].start, moments[i].end, captionStyle
          );
        } catch (err) {
          console.log(`[worker] ASS build failed for clip ${i}: ${err.message.slice(0, 120)}`);
        }
      }
      assPaths.push(assPath);
      await progress.item(i, moments.length);
    }

    // 9. LOOK + SIGNATURE + MUSIC + END CARD — one encode, then upload
    await progress.stage('applying_look');
    const musicPath = settings.music ? await downloadAsset(settings.music, tmpDir, 'music') : null;
    const logoPath = settings.signature && settings.signature.mode === 'logo'
      ? await downloadAsset(settings.signature.logo, tmpDir, 'logo') : null;
    const endCardPath = settings.endCard ? await downloadAsset(settings.endCard, tmpDir, 'endcard') : null;

    const dims = getAspectDimensions(aspectRatio, exportSize);
    const createdClips = [];
    // Reclaim heap high-water from earlier stages before the memory-heaviest
    // part (per-clip final render) — container limit is 512MB total.
    if (global.gc) { try { global.gc(); } catch {} }
    for (let i = 0; i < moments.length; i++) {
      const moment = moments[i];
      let finalPath = path.join(tmpDir, `final-${i}.mp4`);

      await renderFinal({
        input: framedPaths[i],
        output: finalPath,
        settings,
        assPath: assPaths[i],
        musicPath,
        logoPath,
        cwd: tmpDir,
      });

      if (endCardPath) {
        const withCard = path.join(tmpDir, `card-${i}.mp4`);
        await appendEndCard({
          input: finalPath,
          endcardPath: endCardPath,
          kind: settings.endCard.type,
          output: withCard,
          dims,
          duration: 2.5,
          cwd: tmpDir,
        });
        finalPath = withCard;
      }

      // Upload to Supabase Storage — stream from disk (a 1080x1920 clip buffer
      // is 25-40MB; holding it on the heap is what OOM-kills us at 512MB)
      const clipFileName = `clips/${userId}/${videoId}/clip-${i + 1}-${Date.now()}.mp4`;
      await uploadFile(clipFileName, fs.createReadStream(finalPath), 'video/mp4');

      const { data: clip, error: clipErr } = await supabase
        .from('clips')
        .insert({
          video_id: videoId,
          user_id: userId,
          download_url: '',
          file_key: clipFileName,
          title: moment.title || `Clip ${i + 1}`,
          start_time: Math.round((moment.start || 0) * 10) / 10,
          end_time: Math.round((moment.end || (moment.start + fallbackLength)) * 10) / 10,
          virality_score: Math.round(Number(moment.score) || 70),
          duration: Math.round((moment.end - moment.start) * 10) / 10,
        })
        .select()
        .single();
      if (clipErr) throw new Error(`Clip DB insert failed: ${clipErr.message}`);
      createdClips.push(clip);
      await progress.item(i, moments.length);
      console.log(`[worker] clip ${i + 1}/${moments.length} rendered + uploaded`);
    }

    // 10. Delete original upload from storage (uploaded files only)
    if (!data.youtubeUrl && fileKey) {
      try { await deleteFile(fileKey); } catch {}
    }

    // 11. Mark done — status completed at a real 100%
    const { error: doneErr } = await supabase
      .from('videos')
      .update({ status: 'completed', progress: 100, clips_count: createdClips.length, error: null })
      .eq('id', videoId);
    if (doneErr) throw new Error(`Completed-status write failed: ${doneErr.message}`);

    console.log(`[worker] job ${videoId} done — ${createdClips.length} clips`);
    return { success: true, clipsCreated: createdClips.length };
  } catch (err) {
    const errMsg = err.message || String(err);
    console.error(`[worker] job ${videoId} FAILED:`, errMsg);
    try {
      await supabase.from('videos').update({ status: 'failed', error: errMsg.slice(0, 20000) }).eq('id', videoId);
    } catch {}
    // Failed jobs are not charged — return the reserved slot
    if (data.claim) {
      try {
        const { refundSlot } = require('../services/usage');
        await refundSlot(data.claim);
        console.log(`[worker] refunded usage slot for ${videoId}`);
      } catch (refundErr) {
        console.error(`[worker] refund failed for ${videoId}:`, refundErr.message);
      }
    }
    throw err;
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    // Return freed heap pages to the OS so the next job starts from a low baseline
    if (global.gc) { try { global.gc(); } catch {} }
  }
}

// Download a settings asset (music / logo / end card) into tmpDir
async function downloadAsset(asset, tmpDir, prefix) {
  if (!asset || !asset.fileKey) return null;
  try {
    const url = await getPresignedDownloadUrl(asset.fileKey);
    const ext = MIME_EXT[String(asset.contentType || '').split(';')[0].trim().toLowerCase()]
      || (String(asset.name || '').match(/\.([a-z0-9]{1,5})$/i)?.[1]) || 'bin';
    const dest = path.join(tmpDir, `${prefix}.${ext}`);
    await downloadFile(url, dest);
    return dest;
  } catch (err) {
    console.log(`[worker] asset download failed (${prefix}): ${err.message.slice(0, 120)} — continuing without it`);
    return null;
  }
}

// ── BullMQ worker (starts on require, same as a separate worker script) ───────
let worker = null;
if (connection.host && connection.password && process.env.REDIS_ENABLED === 'true') {
  worker = new Worker('video-processing', async (job) => processVideoJob(job.data), {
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

// Evenly spaced fallback clips
function evenlySpacedClips(duration, length = 45, max = 5) {
  if (duration <= 60) return [{ start: 0, end: Math.min(duration, length) }];
  const usable = Math.max(0, duration - length);
  const step = Math.max(length * 0.5, usable / max);
  const clips = [];
  for (let start = 0; start < usable; start += step) {
    clips.push({
      start: Math.round(start * 10) / 10,
      end: Math.min(Math.round((start + length) * 10) / 10, Math.round(duration * 10) / 10),
    });
    if (clips.length >= max) break;
  }
  return clips;
}

module.exports = { worker, processVideoJob, ACTIVE_STATUSES };
