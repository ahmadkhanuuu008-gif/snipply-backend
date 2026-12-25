// Final render: look + captions burn + signature + music mix in ONE encode,
// plus end-card append. Everything the user chose lands in the output here.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const runFile = promisify(execFile);
const { runFfmpeg, getAspectDimensions } = require('./ffmpeg');
const { lookFilters, effectFilters } = require('./look');

const f = (n) => String(Math.round(n * 1000) / 1000);

/** Look + effect sliders as one linear filter list (no branching). */
function videoLinearChain(settings = {}) {
  return [
    ...lookFilters(settings.look, settings.lookStrength),
    ...effectFilters(settings).linear,
  ];
}

/** Does the file have an audio stream? (false → don't reference [0:a]) */
async function hasAudio(filePath) {
  try {
    const { stdout } = await runFile('ffprobe', [
      '-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index',
      '-of', 'csv=p=0', filePath,
    ], { timeout: 30 * 1000 });
    return String(stdout || '').trim().length > 0;
  } catch {
    return false;
  }
}

// Path usable inside a filtergraph from cwd: relative when possible, else
// absolute with ':' and quotes escaped (Windows drive letters).
function filterPath(p, cwd) {
  const rel = path.relative(cwd, p);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.replace(/\\/g, '/');
  return String(p).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

/**
 * Render a clip's final pass: grade + burn + signature + music in one encode.
 * @param {object} opts
 *   input     - cut/reframed clip (absolute)
 *   output    - final mp4 (absolute, inside cwd)
 *   settings  - validated clip settings
 *   assPath   - subtitle file or null
 *   musicPath - music file or null
 *   logoPath  - signature logo or null
 *   cwd       - working directory (output lives here)
 */
async function renderFinal({ input, output, settings = {}, assPath = null, musicPath = null, logoPath = null, cwd }) {
  const dir = cwd || path.dirname(output);
  const base = path.basename(output);
  const sigText = settings.signature && settings.signature.mode === 'text' ? settings.signature.text : '';
  const dims = getAspectDimensions(settings.aspectRatio || '9:16', settings.exportSize || '1080');
  const audioIn = await hasAudio(input);

  // ── inputs: 0=video, 1=music?, logo? ─────────────────────────────────────
  const inputs = ['-i', filterPath(input, dir)];
  if (musicPath) inputs.push('-stream_loop', '-1', '-i', filterPath(musicPath, dir));
  if (logoPath) inputs.push('-i', filterPath(logoPath, dir));
  const logoIdx = 1 + (musicPath ? 1 : 0);

  // ── video graph ───────────────────────────────────────────────────────────
  const parts = [];
  let cur = '0:v';
  let n = 0;
  const next = () => `v${n++}`;
  const push = (filter, to) => {
    parts.push(`[${cur}]${filter}[${to}]`);
    cur = to;
  };

  const linear = videoLinearChain(settings);
  if (linear.length) push(linear.join(','), next());

  const { graph: glowGraph } = effectFilters(settings);
  if (glowGraph) push(glowGraph, next()); // starts with split[...] → valid after [cur]

  if (assPath) push(`ass=filename='${filterPath(assPath, dir)}'`, next());

  if (logoPath) {
    const lw = Math.round(dims.w * 0.14);
    const lh = Math.round(dims.h * 0.10);
    parts.push(`[${logoIdx}:v]scale=${lw}:${lh}:force_original_aspect_ratio=decrease,format=rgba,colorchannelmixer=aa=0.85[sigL]`);
    const main = cur;
    parts.push(`[${main}][sigL]overlay=x='W-w-36':y='H-h-44'[vSig]`);
    cur = 'vSig';
  } else if (sigText) {
    fs.writeFileSync(path.join(dir, 'signature.txt'), sigText, 'utf8');
    const fs2 = Math.max(14, Math.round(dims.h * 0.033));
    const bw = Math.max(1, Math.round(dims.h * 0.0025));
    push(
      `drawtext=font='DejaVu Sans':textfile='signature.txt':fontsize=${fs2}:` +
      `fontcolor=white@0.88:borderw=${bw}:bordercolor=black@0.55:` +
      `x=w-tw-36:y=h-th-44`,
      next()
    );
  }

  parts.push(`[${cur}]null[vout]`);

  // ── audio graph ───────────────────────────────────────────────────────────
  let hasOut = false;
  if (musicPath && audioIn) {
    const vol = Math.min(100, Math.max(0, Number(settings.music?.volume ?? 30))) / 100;
    parts.push(`[0:a]volume=${settings.muteVideo ? 0 : 1}[aOrig]`);
    parts.push(`[1:a]volume=${f(vol)}[aMus]`);
    parts.push(`[aOrig][aMus]amix=inputs=2:duration=first:dropout_transition=2:normalize=0[aout]`);
    hasOut = true;
  } else if (musicPath && !audioIn) {
    const vol = Math.min(100, Math.max(0, Number(settings.music?.volume ?? 30))) / 100;
    parts.push(`[1:a]volume=${f(vol)}[aout]`);
    hasOut = true;
  } else if (settings.muteVideo && audioIn) {
    parts.push(`[0:a]volume=0[aout]`);
    hasOut = true;
  }

  const args = [...inputs, '-filter_complex', parts.join(';'), '-map', '[vout]'];
  if (hasOut) args.push('-map', '[aout]');
  else args.push('-map', '0:a?');
  args.push(
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
    '-c:a', 'aac', '-b:a', '160k',
    '-movflags', '+faststart', '-threads', '2'
  );
  if (musicPath && !audioIn) args.push('-shortest');
  args.push(base);

  await runFfmpeg(args, { cwd: dir });
  if (!fs.existsSync(output)) throw new Error('final render produced no output');
  return output;
}

/**
 * Append an end card: image → 2.5s still, video → its own length.
 * Matched dims/fps + silent audio for images so concat stays in sync.
 */
async function appendEndCard({ input, endcardPath, kind = 'endcard_image', output, dims, duration = 2.5, cwd }) {
  const dir = cwd || path.dirname(output);
  const base = path.basename(output);
  const { w, h } = dims;
  const relIn = filterPath(input, dir);
  const relCard = filterPath(endcardPath, dir);
  const isVideo = kind === 'endcard_video';
  const cardHasAudio = isVideo ? await hasAudio(endcardPath) : false;

  const fit = `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30`;
  const parts = [
    `[0:v]${fit}[v0]`,
    `[1:v]${fit}[v1]`,
    `[0:a]aresample=44100,aformat=channel_layouts=stereo[a0]`,
  ];
  if (isVideo && cardHasAudio) {
    parts.push(`[1:a]aresample=44100,aformat=channel_layouts=stereo,atrim=0:${duration},apad[a1]`);
  } else {
    parts.push(`anullsrc=r=44100:cl=stereo,atrim=0:${duration}[a1]`);
  }
  parts.push(`[v0][a0][v1][a1]concat=n=2:v=1:a=1[vout][aout]`);

  const inputs = ['-i', relIn];
  if (isVideo) inputs.push('-i', relCard);
  else inputs.push('-loop', '1', '-t', String(duration), '-i', relCard);

  await runFfmpeg([
    ...inputs,
    '-filter_complex', parts.join(';'),
    '-map', '[vout]', '-map', '[aout]',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
    '-c:a', 'aac', '-b:a', '160k',
    '-movflags', '+faststart', '-threads', '2',
    base,
  ], { cwd: dir });

  if (!fs.existsSync(output)) throw new Error('end card append produced no output');
  return output;
}

module.exports = { renderFinal, appendEndCard, videoLinearChain, hasAudio };
