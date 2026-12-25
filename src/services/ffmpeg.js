// FFmpeg wrappers: extract audio, cut/reframe to aspect, final renders.
// All commands run via execFile (no shell interpolation) with explicit cwd so
// filter paths (ass/textfile) can be relative — which also keeps Windows
// drive-letter colons out of filter strings.
const { exec, execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const path = require('path');
const execAsync = promisify(exec);
const runFile = promisify(execFile);

const OPTS = { timeout: 10 * 60 * 1000 };

function ffmpegError(err, cmd) {
  const exitCode = err.code !== undefined ? err.code : 'N/A';
  const signal = err.signal || 'N/A';
  const stderr = err.stderr ? `\nSTDERR (last 20000): ${String(err.stderr).slice(-20000)}` : '';
  const stdout = err.stdout ? `\nSTDOUT (last 5000): ${String(err.stdout).slice(-5000)}` : '';
  return new Error(`FFmpeg failed (exit=${exitCode}, signal=${signal}): ${cmd}${stderr}${stdout}`);
}

/** Run ffmpeg with an argv array (no shell). Throws a rich error on failure. */
async function runFfmpeg(args, { cwd, timeout } = {}) {
  try {
    await runFile('ffmpeg', ['-hide_banner', '-y', ...args], {
      cwd,
      timeout: timeout || OPTS.timeout,
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (err) {
    throw ffmpegError(err, `ffmpeg ${args.join(' ')}`);
  }
}

// Extract audio (16k mono WAV) from video for transcription
async function extractAudioWav(videoPath, outputPath) {
  try {
    await execAsync(
      `ffmpeg -i "${videoPath}" -vn -ar 16000 -ac 1 -c:a pcm_s16le "${outputPath}" -y`,
      OPTS
    );
  } catch (err) {
    throw ffmpegError(err, `extractAudioWav: ${videoPath} -> ${outputPath}`);
  }
  return outputPath;
}

// ── Output dimensions ────────────────────────────────────────────────────────
const ASPECT_MAP = {
  '9:16': { w: 1080, h: 1920 },
  '4:5': { w: 1080, h: 1350 },
  '3:4': { w: 1080, h: 1440 },
  '1:1': { w: 1080, h: 1080 },
  '4:3': { w: 1440, h: 1080 },
  '16:9': { w: 1920, h: 1080 },
};

// exportSize: 1080|720|480|360 (new spec) or 720p/auto (legacy UI)
const SIZE_FACTOR = { '1080': 1, '1080p': 1, auto: 1, '720': 2 / 3, '720p': 2 / 3, '480': 480 / 1080, '360': 360 / 1080 };

const even = (n) => Math.max(2, Math.round(n / 2) * 2);

function getAspectDimensions(ratio, exportSize) {
  const base = ASPECT_MAP[ratio] || ASPECT_MAP['9:16'];
  const factor = SIZE_FACTOR[String(exportSize ?? 'auto')] ?? 1;
  if (factor === 1) return { w: base.w, h: base.h };
  return { w: even(base.w * factor), h: even(base.h * factor) };
}

/** width/height/fps of a media file via ffprobe. */
async function getVideoInfo(videoPath) {
  const { stdout } = await runFile('ffprobe', [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height,avg_frame_rate,r_frame_rate',
    '-of', 'json', videoPath,
  ], { timeout: 60 * 1000, maxBuffer: 4 * 1024 * 1024 });
  const info = JSON.parse(stdout || '{}');
  const s = (info.streams && info.streams[0]) || {};
  const rate = s.avg_frame_rate && s.avg_frame_rate !== '0/0' ? s.avg_frame_rate : (s.r_frame_rate || '30/1');
  const [num, den] = String(rate).split('/').map(Number);
  const fps = den ? num / den : 30;
  return { width: Number(s.width) || 0, height: Number(s.height) || 0, fps: fps > 0 && fps <= 240 ? fps : 30 };
}

// ── Cutting ──────────────────────────────────────────────────────────────────

/**
 * Cut [start,end] and scale+pad to the target aspect/size in one pass.
 * @param {string} [preFilter] extra leading filter (e.g. face crop chain)
 * @param {string} [cwd] working dir (for relative filter paths)
 */
async function makeClip(videoPath, start, end, outputPath, ratio = '9:16', exportSize = '1080', opts = {}) {
  const duration = Math.max(0.5, end - start);
  const { w, h } = getAspectDimensions(ratio, exportSize);
  const pre = opts.preFilter ? `${opts.preFilter},` : '';
  const vf = `${pre}scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`;
  const out = path.basename(outputPath);
  const base = ['-ss', String(start), '-i', videoPath, '-t', String(duration), '-vf', vf];
  const attempts = [
    [...base, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', '-threads', '2', out],
    [...base, '-movflags', '+faststart', '-threads', '2', out],
  ];
  let lastErr = null;
  for (const args of attempts) {
    try {
      await runFfmpeg(args, { cwd: opts.cwd });
      if (fs.existsSync(outputPath)) return outputPath;
    } catch (err) { lastErr = err; }
  }
  throw lastErr || new Error('ffmpeg did not produce a clip');
}

/** Cut [start,end] at SOURCE resolution (reframe pass runs after this). */
async function cutSegment(videoPath, start, end, outputPath, opts = {}) {
  const duration = Math.max(0.5, end - start);
  const out = path.basename(outputPath);
  const base = ['-ss', String(start), '-i', videoPath, '-t', String(duration)];
  const attempts = [
    [...base, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', '-threads', '2', out],
    [...base, '-movflags', '+faststart', '-threads', '2', out],
  ];
  let lastErr = null;
  for (const args of attempts) {
    try {
      await runFfmpeg(args, { cwd: opts.cwd });
      if (fs.existsSync(outputPath)) return outputPath;
    } catch (err) { lastErr = err; }
  }
  throw lastErr || new Error('ffmpeg did not produce a segment');
}

// Standalone reframe helper (used when a clip needs a ratio change after cutting)
async function convertToAspectRatio(inputPath, outputPath, ratio = '9:16', exportSize = '1080') {
  const { w, h } = getAspectDimensions(ratio, exportSize);
  const out = path.basename(outputPath);
  try {
    await runFfmpeg([
      '-i', inputPath,
      '-vf', `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`,
      '-c:a', 'copy', out,
    ], { cwd: path.dirname(outputPath) });
  } catch (err) {
    throw ffmpegError(err, `convertToAspectRatio(${ratio}): ${inputPath} -> ${outputPath}`);
  }
  return outputPath;
}

async function getVideoDuration(videoPath) {
  const { stdout } = await execAsync(
    `ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${videoPath}"`,
    OPTS
  );
  return parseFloat(stdout.trim());
}

module.exports = {
  extractAudioWav, makeClip, cutSegment, getVideoDuration, getVideoInfo,
  getAspectDimensions, convertToAspectRatio, runFfmpeg, ffmpegError, ASPECT_MAP,
};
