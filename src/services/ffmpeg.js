// FFmpeg wrappers: extract audio, cut+convert to 9:16, get duration
const { exec } = require('child_process');
const path = require('path');
const fs = require('fs');
const { promisify } = require('util');
const execAsync = promisify(exec);
const { trackFaces, buildReframeChain } = require('./reframe');

const OPTS = { timeout: 10 * 60 * 1000 };

function ffmpegError(err, cmd) {
  const exitCode = err.code !== undefined ? err.code : 'N/A';
  const signal = err.signal || 'N/A';
  const stderr = err.stderr ? `\nSTDERR (last 20000): ${err.stderr.slice(-20000)}` : '';
  const stdout = err.stdout ? `\nSTDOUT (last 5000): ${err.stdout.slice(-5000)}` : '';
  return new Error(`FFmpeg failed (exit=${exitCode}, signal=${signal}): ${cmd}${stderr}${stdout}`);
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

// Cut + convert to the requested aspect ratio in one pass
const ASPECT_MAP = {
  '9:16': { w: 1080, h: 1920 },
  '4:5': { w: 1080, h: 1350 },
  '3:4': { w: 1080, h: 1440 },
  '1:1': { w: 1080, h: 1080 },
  '4:3': { w: 1440, h: 1080 },
  '16:9': { w: 1920, h: 1080 },
};

const even = (n) => Math.max(2, Math.round(n / 2) * 2);

// Export size = short-side class: 1080/720/480/360 (auto = 1080).
// 9:16 -> 1080x1920 / 720x1280 / 480x854 / 360x640; 16:9 -> 1920x1080 /
// 1280x720 / 854x480 / 640x360; square 1080/720/480/360.
function normalizeExportSize(exportSize) {
  const raw = String(exportSize ?? 'auto').trim().toLowerCase().replace(/p$/i, '');
  return ['1080', '720', '480', '360'].includes(raw) ? raw : '1080';
}
function getAspectDimensions(ratio, exportSize) {
  const base = ASPECT_MAP[ratio] || ASPECT_MAP['9:16'];
  const scale = Number(normalizeExportSize(exportSize)) / 1080;
  return { w: even(base.w * scale), h: even(base.h * scale) };
}

// Crop-to-fill reframe (never letterbox pad): scale up until both sides
// cover the target, then center-crop the overflow.
function reframeFilter(w, h) {
  return `scale=${w}:${h}:force_original_aspect_ratio=increase:flags=lanczos,crop=${w}:${h},setsar=1`;
}

// Quality ladder within free-tier render limits: lower CRF than before
// (was ultrafast/CRF26), veryfast preset, 160k audio, faststart.
function encodeArgs(exportSize, { intermediate = false } = {}) {
  const size = normalizeExportSize(exportSize);
  const crf = intermediate ? 16 : { '1080': 19, '720': 20, '480': 21, '360': 22 }[size];
  const audioKbps = size === '1080' || size === '720' ? 160 : 128;
  return `-c:v libx264 -profile:v high -pix_fmt yuv420p -preset veryfast -crf ${crf} ` +
    `-c:a aac -b:a ${audioKbps}k -ar 48000 -movflags +faststart -threads 1`;
}

async function getVideoInfo(videoPath) {
  const { stdout } = await execAsync(
    `ffprobe -v error -select_streams v:0 -show_entries stream=width,height,avg_frame_rate -of csv=p=0 "${videoPath}"`, OPTS);
  const [iw, ih, rate] = stdout.trim().split(',');
  const [num, den] = String(rate || '30/1').split('/').map(Number);
  return { iw: Number(iw), ih: Number(ih), fps: den ? num / den : 30 };
}

async function makeClip(videoPath, start, end, outputPath, ratio = '9:16', exportSize = 'auto', options = {}) {
  const duration = Math.max(0.5, end - start);
  const { w, h } = getAspectDimensions(ratio, exportSize);
  // MediaPipe face tracking is AUTOMATIC in clipping — no user option or
  // toggle. Crop window follows the face, then scale to export size.
  // Only if MediaPipe/no-face is unavailable does it fall back to center crop.
  let vf = reframeFilter(w, h);
  {
    try {
      const { iw, ih, fps } = await getVideoInfo(videoPath);
      if (iw > 0 && ih > 0 && Math.abs(iw / ih - w / h) > 0.02) {
        const track = await trackFaces(videoPath, start, end, path.dirname(outputPath));
        const chain = await buildReframeChain({ ratio, exportSize, followFace: true, track, iw, ih, fps, start });
        vf = `${chain},scale=${w}:${h}:flags=lanczos,setsar=1`;
        console.log(`[reframe] ${track ? `MediaPipe face track (${track.length} samples)` : 'center crop'} ${iw}x${ih} -> ${w}x${h} (${ratio})`);
      }
    } catch (err) {
      console.log(`[reframe] face tracking unavailable (${err.message.slice(0, 100)}) — center crop fallback`);
    }
  }
  const cmdWithCodecs =
    `ffmpeg -ss ${start} -i "${videoPath}" -t ${duration} ` +
    `-vf "${vf}" ${encodeArgs(exportSize, options)} "${outputPath}" -y`;
  const cmdNoCodecs =
    `ffmpeg -ss ${start} -i "${videoPath}" -t ${duration} ` +
    `-vf "${vf}" ` +
    `-movflags +faststart -threads 1 "${outputPath}" -y`;

  try {
    await execAsync(cmdWithCodecs, OPTS);
  } catch (err1) {
    // Fallback: let ffmpeg pick default codecs (libx264/aac may not be built in)
    try {
      await execAsync(cmdNoCodecs, OPTS);
    } catch (err2) {
      throw ffmpegError(err2, cmdNoCodecs + '\n(FIRST ATTEMPT ALSO FAILED)');
    }
  }
  if (!fs.existsSync(outputPath)) throw new Error('ffmpeg did not produce a clip');
  return outputPath;
}

// Standalone reframe helper (used when a clip needs a ratio change after cutting)
async function convertToAspectRatio(inputPath, outputPath, ratio = '9:16', exportSize = 'auto') {
  const { w, h } = getAspectDimensions(ratio, exportSize);
  try {
    await execAsync(
      `ffmpeg -i "${inputPath}" -vf "${reframeFilter(w, h)}" ${encodeArgs(exportSize)} "${outputPath}" -y`,
      OPTS
    );
  } catch (err) {
    throw ffmpegError(err, `convertToAspectRatio(${ratio}): ${inputPath} -> ${outputPath}`);
  }
  return outputPath;
}

// Get video duration via ffprobe
async function getVideoDuration(videoPath) {
  const { stdout } = await execAsync(
    `ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${videoPath}"`,
    OPTS
  );
  return parseFloat(stdout.trim());
}

module.exports = { extractAudioWav, makeClip, getVideoInfo, getVideoDuration, getAspectDimensions, convertToAspectRatio, normalizeExportSize, reframeFilter, encodeArgs };
