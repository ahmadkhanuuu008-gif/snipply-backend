// Whisper transcription via Groq (no local model hosting needed).
// Model: whisper-large-v3-turbo by default (faster/cheaper than large-v3,
// same word-timestamp quality for captions). Override with WHISPER_MODEL.
//
// Size handling (fix for Groq 413 "Request Entity Too Large"):
// Callers hand us 16kHz mono WAV (~1.92 MB/min), so any video longer than
// ~13 minutes exceeded Groq's 25 MB upload limit and captions-on jobs
// failed. Now audio over the safe threshold is first compressed to
// 32 kbps mono MP3 (~0.24 MB/min, ~8x smaller); if it is still too large
// (very long videos) it is split into time chunks, each chunk is
// transcribed separately, and word/segment timestamps are offset back
// onto the original timeline before merging.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

let client = null;
function getClient() {
  if (!process.env.GROQ_API_KEY) {
    throw new Error('GROQ_API_KEY is not set — Whisper transcription unavailable');
  }
  if (!client) client = new (require('groq-sdk'))({ apiKey: process.env.GROQ_API_KEY });
  return client;
}

// Stay safely under Groq's 25 MB limit (multipart overhead included).
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
// Compress anything bigger than this; small files go as-is (no re-encode).
const COMPRESS_ABOVE_BYTES = 5 * 1024 * 1024;
// 32 kbps mono is plenty for speech recognition.
const MP3_BITRATE = '32k';
const BYTES_PER_SECOND = 4000; // 32 kbps
// ~83 min of 32 kbps audio is ~20 MB; chunk well before that.
const MAX_CHUNK_SECONDS = 45 * 60;

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        err.message = `${cmd} failed: ${String(stderr || err.message).slice(-500)}`;
        reject(err);
      } else resolve(stdout);
    });
  });
}

async function probeDurationSeconds(filePath) {
  try {
    const out = await run('ffprobe', [
      '-v', 'error', '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1', filePath,
    ]);
    const d = parseFloat(String(out).trim());
    return Number.isFinite(d) && d > 0 ? d : null;
  } catch {
    return null;
  }
}

// Plan chunk start offsets for a duration. Pure; exported for tests.
function planChunks(durationSeconds, maxChunkSeconds = MAX_CHUNK_SECONDS) {
  if (!durationSeconds || durationSeconds <= maxChunkSeconds) return [0];
  const starts = [];
  for (let s = 0; s < durationSeconds; s += maxChunkSeconds) starts.push(s);
  return starts;
}

// Compress (and if needed split) audio into upload-sized MP3 chunk files.
// Returns { dir, chunks: [{ file, offsetSeconds }] }; caller cleans dir.
async function prepareChunks(audioFilePath, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snipply-whisper-'));
  try {
    const duration = options.durationSeconds || (await probeDurationSeconds(audioFilePath));
    const starts = planChunks(duration, options.maxChunkSeconds);
    const chunks = [];
    for (let i = 0; i < starts.length; i++) {
      const start = starts[i];
      const out = path.join(dir, `chunk-${i}.mp3`);
      const args = ['-v', 'error'];
      if (start > 0) args.push('-ss', String(start));
      args.push('-i', audioFilePath);
      if (starts.length > 1) args.push('-t', String(options.maxChunkSeconds || MAX_CHUNK_SECONDS));
      args.push('-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', MP3_BITRATE, '-y', out);
      await run('ffmpeg', args);
      if (!fs.existsSync(out) || fs.statSync(out).size === 0) {
        throw new Error('Audio compression produced an empty file');
      }
      chunks.push({ file: out, offsetSeconds: start });
    }
    return { dir, chunks };
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}

// Merge per-chunk verbose_json results, offsetting timestamps. Pure.
function mergeTranscriptions(parts) {
  // parts: [{ offsetSeconds, result }]
  if (parts.length === 1 && !parts[0].offsetSeconds) return parts[0].result;
  const merged = { text: '', words: [], segments: [], language: undefined, duration: 0 };
  let segId = 0;
  for (const { offsetSeconds, result } of parts) {
    if (!result) continue;
    if (result.text) merged.text += (merged.text ? ' ' : '') + String(result.text).trim();
    if (!merged.language && result.language) merged.language = result.language;
    for (const w of result.words || []) {
      merged.words.push({ ...w, start: (w.start || 0) + offsetSeconds, end: (w.end || 0) + offsetSeconds });
    }
    for (const s of result.segments || []) {
      merged.segments.push({
        ...s,
        id: segId++,
        start: (s.start || 0) + offsetSeconds,
        end: (s.end || 0) + offsetSeconds,
        words: Array.isArray(s.words)
          ? s.words.map((w) => ({ ...w, start: (w.start || 0) + offsetSeconds, end: (w.end || 0) + offsetSeconds }))
          : s.words,
      });
    }
    const end = offsetSeconds + (Number(result.duration) || 0);
    if (end > merged.duration) merged.duration = end;
  }
  return merged;
}

// Whisper takes ISO-639-1; map UI codes it does not accept directly.
function normalizeWhisperLanguage(code) {
  if (!code || code === 'auto') return undefined;
  const map = { 'zh-TW': 'zh', fil: 'tl', hinglish: undefined };
  const mapped = Object.prototype.hasOwnProperty.call(map, code) ? map[code] : String(code).toLowerCase();
  return /^[a-z]{2,3}$/.test(mapped || '') ? mapped : undefined;
}

async function transcribeOneFile(groq, filePath, options) {
  const makeParams = () => {
    const params = {
      file: fs.createReadStream(filePath),
      model: options.model || process.env.WHISPER_MODEL || 'whisper-large-v3-turbo',
      response_format: 'verbose_json',
      timestamp_granularities: ['word', 'segment'],
    };
    const language = normalizeWhisperLanguage(options.language);
    if (language) params.language = language;
    return params;
  };
  try {
    return await groq.audio.transcriptions.create(makeParams());
  } catch (err) {
    // One retry on transient failures (rate limit / 5xx / network)
    const status = err && (err.status || err.statusCode);
    if (status === 429 || (status >= 500 && status < 600) || !status) {
      await new Promise((r) => setTimeout(r, 2000));
      return groq.audio.transcriptions.create(makeParams());
    }
    throw err;
  }
}

async function transcribeAudio(audioFilePath, options = {}) {
  const groq = options.client || getClient();
  const size = fs.statSync(audioFilePath).size;

  // Small file: send as-is, exactly like before.
  if (size <= COMPRESS_ABOVE_BYTES) {
    return transcribeOneFile(groq, audioFilePath, options);
  }

  // Large file: compress to 32 kbps MP3 and chunk if still needed, so no
  // single Groq request can hit the 25 MB limit (413).
  let prepared = await prepareChunks(audioFilePath, options);
  try {
    const oversized = prepared.chunks.some((c) => fs.statSync(c.file).size > MAX_UPLOAD_BYTES);
    if (oversized) {
      // Duration probe must have failed; fall back to size-based chunking
      // of the compressed stream (32 kbps => bytes/second is known).
      const totalSeconds = Math.ceil(fs.statSync(prepared.chunks[0].file).size / BYTES_PER_SECOND);
      const maxChunkSeconds = Math.floor(MAX_UPLOAD_BYTES / BYTES_PER_SECOND / 2);
      fs.rmSync(prepared.dir, { recursive: true, force: true });
      prepared = await prepareChunks(audioFilePath, { ...options, durationSeconds: totalSeconds, maxChunkSeconds });
    }
    const parts = [];
    for (const chunk of prepared.chunks) {
      const result = await transcribeOneFile(groq, chunk.file, options);
      parts.push({ offsetSeconds: chunk.offsetSeconds, result });
    }
    return mergeTranscriptions(parts);
  } finally {
    fs.rmSync(prepared.dir, { recursive: true, force: true });
  }
}

module.exports = {
  transcribeAudio,
  normalizeWhisperLanguage,
  // Exported for tests / verification.
  planChunks,
  mergeTranscriptions,
  prepareChunks,
  MAX_UPLOAD_BYTES,
};
