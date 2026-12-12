// FFmpeg wrappers: extract audio, cut+convert to 9:16, get duration
const { exec } = require('child_process');
const path = require('path');
const fs = require('fs');
const { promisify } = require('util');
const execAsync = promisify(exec);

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

const even = (n) => Math.round(n / 2) * 2;

// Output dimensions for an aspect ratio ('auto' exportSize = 1080p base)
function getAspectDimensions(ratio, exportSize) {
  const base = ASPECT_MAP[ratio] || ASPECT_MAP['9:16'];
  if (exportSize === '720p') {
    return { w: even(base.w * (2 / 3)), h: even(base.h * (2 / 3)) };
  }
  return { w: base.w, h: base.h };
}

async function makeClip(videoPath, start, end, outputPath, ratio = '9:16', exportSize = 'auto') {
  const duration = Math.max(0.5, end - start);
  const { w, h } = getAspectDimensions(ratio, exportSize);
  const vf = `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`;
  const cmdWithCodecs =
    `ffmpeg -ss ${start} -i "${videoPath}" -t ${duration} ` +
    `-vf "${vf}" ` +
    `-c:v libx264 -preset ultrafast -crf 26 -c:a aac -b:a 96k -movflags +faststart -threads 2 "${outputPath}" -y`;
  const cmdNoCodecs =
    `ffmpeg -ss ${start} -i "${videoPath}" -t ${duration} ` +
    `-vf "${vf}" ` +
    `-movflags +faststart -threads 2 "${outputPath}" -y`;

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
      `ffmpeg -i "${inputPath}" -vf "scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2" -c:a copy "${outputPath}" -y`,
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

module.exports = { extractAudioWav, makeClip, getVideoDuration, getAspectDimensions, convertToAspectRatio };
