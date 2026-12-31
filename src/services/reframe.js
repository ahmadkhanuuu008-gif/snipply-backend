// Reframe: crop-to-aspect with followFace (MediaPipe face tracking).
//
// How it works:
//  1. scripts/faceTrack.py samples the clip segment (~4 Hz), runs MediaPipe
//     face detection and returns normalized face boxes {t,x,y,w,h}.
//  2. We smooth the track (moving average), cap it to ~24 keyframes and build
//     a piecewise-linear ffmpeg `crop` x/y expression over frame number n —
//     so the crop glides after the speaker without per-frame re-encoding hacks.
//  3. If tracking is unavailable (no mediapipe / no face found), we fall back
//     to a centered crop — output still matches the chosen aspect ratio.
//
// Safe-zone framing (vertical short-form, e.g. Reels/Shorts/TikTok):
//  - Eyeline in the upper third (~32% from top), never dead-center/down low.
//  - Face slightly left of center (~47%) so it stays clear of the right-side
//    action buttons; captions/hook text then sit in the safe middle band,
//    clear of the top UI and the bottom description/buttons zones.
const { execFile } = require('child_process');
const { promisify } = require('util');
const path = require('path');
const fs = require('fs');
const run = promisify(execFile);

const SCRIPT = path.join(__dirname, '..', '..', 'scripts', 'faceTrack.py');

const pythonBin = () => process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3');
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

/** Largest region of source (iw×ih) matching target aspect ratio. */
function targetCropSize(iw, ih, targetAR) {
  let cw = iw;
  let ch = iw / targetAR;
  if (ch > ih) {
    ch = ih;
    cw = ih * targetAR;
  }
  return { cw: even(cw), ch: even(ch) };
}

const ASPECT_AR = {
  '9:16': 9 / 16, '4:5': 4 / 5, '3:4': 3 / 4,
  '1:1': 1, '4:3': 4 / 3, '16:9': 16 / 9,
};

/**
 * Run face tracking on [start,end] of videoPath.
 * @returns {Promise<Array<{t:number,x:number,y:number,w:number,h:number}>|null>}
 *   null = tracking unavailable (caller falls back to center crop)
 */
async function trackFaces(videoPath, start, end, cwd) {
  if (!fs.existsSync(SCRIPT)) return null;
  try {
    const { stdout } = await run(pythonBin(), [
      SCRIPT, videoPath, String(start), String(end),
    ], { cwd, timeout: 4 * 60 * 1000, maxBuffer: 8 * 1024 * 1024 });
    const line = stdout.trim().split('\n').filter(Boolean).pop();
    const data = JSON.parse(line);
    if (!data || data.ok !== true || !Array.isArray(data.faces) || data.faces.length === 0) {
      console.log(`[reframe] face track: ${data ? data.reason || 'no faces' : 'no output'} — center crop fallback`);
      return null;
    }
    return data.faces;
  } catch (err) {
    console.log(`[reframe] face track failed (${err.message.slice(0, 100)}) — center crop fallback`);
    return null;
  }
}

/** Moving-average smoothing + keyframe capping (max 24 points). */
function smoothTrack(track, windowSec = 1.2, maxPoints = 24) {
  if (!track || track.length === 0) return null;
  const sorted = [...track].sort((a, b) => a.t - b.t);
  const half = windowSec / 2;
  const smoothed = sorted.map((p) => {
    const near = sorted.filter((q) => Math.abs(q.t - p.t) <= half);
    const avg = (key) => near.reduce((s, q) => s + q[key], 0) / near.length;
    return { t: p.t, x: avg('x'), y: avg('y'), w: avg('w'), h: avg('h') };
  });
  if (smoothed.length <= maxPoints) return smoothed;
  const step = (smoothed.length - 1) / (maxPoints - 1);
  const out = [];
  for (let i = 0; i < maxPoints; i++) out.push(smoothed[Math.round(i * step)]);
  return out;
}

/**
 * Build piecewise-linear crop x/y expressions over frame number n.
 * @returns {{xExpr:string, yExpr:string}}
 */
function cropExpressions(points, { cw, ch, iw, ih, fps }) {
  const clampX = (v) => Math.min(Math.max(0, v), Math.max(0, iw - cw));
  const clampY = (v) => Math.min(Math.max(0, v), Math.max(0, ih - ch));
  const vertical = ch > cw;
  const faceX = vertical ? 0.47 : 0.5;   // clear of right-side buttons
  const eyeY = vertical ? 0.32 : 0.42;   // eyeline upper third, not center
  const pts = points.map((p) => ({
    n: Math.max(0, Math.round(p.t * fps)),
    // eyes sit ~35% down the face box; place that line at eyeY of the crop
    x: clampX((p.x + p.w / 2) * iw - cw * faceX),
    y: clampY((p.y + p.h * 0.35) * ih - ch * eyeY),
  }));
  // de-duplicate frame numbers (keep last)
  const dedup = [];
  for (const p of pts) {
    if (dedup.length && dedup[dedup.length - 1].n === p.n) dedup[dedup.length - 1] = p;
    else dedup.push(p);
  }
  const num = (v) => String(Math.round(v));
  const seg = (a, b) => `${num(a.x)}+(${num(b.x - a.x)})*(n-${a.n})/${Math.max(1, b.n - a.n)}`;
  const segY = (a, b) => `${num(a.y)}+(${num(b.y - a.y)})*(n-${a.n})/${Math.max(1, b.n - a.n)}`;

  let xExpr = num(dedup[0].x);
  let yExpr = num(dedup[0].y);
  for (let i = dedup.length - 1; i >= 1; i--) {
    const a = dedup[i - 1];
    const b = dedup[i];
    xExpr = `if(lt(n,${b.n}),${xExpr},${seg(a, b)})`;
    yExpr = `if(lt(n,${b.n}),${yExpr},${segY(a, b)})`;
  }
  return { xExpr, yExpr };
}

/**
 * Build the crop+scale+pad chain for a clip.
 * @param {object} opts
 *   ratio, exportSize, followFace, track (raw faces or null),
 *   iw, ih (source dims), fps (source fps), start (clip start, for track t offset)
 * @returns {Promise<string>} ffmpeg filter chain (comma-separated)
 */
async function buildReframeChain(opts) {
  const { ratio = '9:16', exportSize = '1080', followFace = true, iw, ih, fps = 30 } = opts;
  const ar = ASPECT_AR[ratio] || ASPECT_AR['9:16'];
  const { cw, ch } = targetCropSize(iw, ih, ar);

  const vertical = ch > cw;
  let xExpr = String(Math.round((iw - cw) * (vertical ? 0.47 : 0.5)));
  let yExpr = String(Math.round((ih - ch) * (vertical ? 0.35 : 0.5)));

  if (followFace && opts.track) {
    const smoothed = smoothTrack(opts.track);
    if (smoothed && smoothed.length >= 2) {
      // track times are absolute (video timeline) → clip-local seconds
      const local = smoothed.map((p) => ({ ...p, t: p.t - (opts.start || 0) }));
      const { xExpr: x, yExpr: y } = cropExpressions(local, { cw, ch, iw, ih, fps });
      xExpr = x;
      yExpr = y;
    }
  }
  return `crop=${cw}:${ch}:x='${xExpr}':y='${yExpr}'`;
}

let mpCheck = 'checking';
(async () => {
  try {
    const { stdout } = await run(pythonBin(), [SCRIPT, '--check'], { timeout: 60000 });
    const data = JSON.parse(stdout.trim().split('\n').filter(Boolean).pop());
    mpCheck = data.ok ? 'mediapipe face tracking ready' : `unavailable: ${data.reason || 'unknown'} (center crop fallback)`;
  } catch (err) { mpCheck = `unavailable: ${err.message.slice(0, 100)} (center crop fallback)`; }
  console.log(`[reframe] ${mpCheck}`);
})();
const mediaPipeStatus = () => mpCheck;

module.exports = { trackFaces, mediaPipeStatus, smoothTrack, cropExpressions, targetCropSize, buildReframeChain, ASPECT_AR };
