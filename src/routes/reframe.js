// POST /api/reframe — upload-only Reframe tool (no link). Free: no credits.
// Multipart: file + ratio + layout + crop. Returns downloadable MP4 whose
// dimensions exactly match the selected ratio/layout/crop.
const router = require('express').Router();
const auth = require('../middleware/auth');
const turnstile = require('../middleware/turnstile');
const multer = require('multer');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const run = promisify(execFile);
const { RATIOS, LAYOUTS, CROPS, buildLayoutFilter } = require('../services/reframeLayout');
const { trackFaces } = require('../services/reframe');
const { getVideoInfo } = require('../services/ffmpeg');
const crypto = require('crypto');

const upload = multer({
  dest: path.join(os.tmpdir(), 'snipply-uploads'),
  limits: { fileSize: 400 * 1024 * 1024, files: 1 },
});
const uploadSingle = (req, res, next) => upload.single('file')(req, res, (err) => {
  if (!err) return next();
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'File too large. Free uploads up to 400MB.' });
  return res.status(400).json({ error: err.message || 'Upload failed' });
});

router.post('/', auth, turnstile, uploadSingle, async (req, res) => {
  // Exact chosen options: a provided-but-invalid choice is an error,
  // never silently swapped for a default the user did not pick.
  const ratio = req.body?.ratio || '9:16';
  const layout = req.body?.layout || 'fill';
  const crop = req.body?.crop || 'original';
  if (!RATIOS[ratio]) return res.status(400).json({ error: `Choose a ratio: ${Object.keys(RATIOS).join(', ')}` });
  if (!LAYOUTS.includes(layout)) return res.status(400).json({ error: `Choose a layout: ${LAYOUTS.join(', ')}` });
  if (!CROPS.includes(crop)) return res.status(400).json({ error: `Choose a crop: ${CROPS.join(', ')}` });
  if (!req.file) return res.status(400).json({ error: 'Upload a video file first.' });
  const inPath = req.file.path;
  const outPath = `${inPath}-reframed.mp4`;
  try {
    const { iw, ih, fps } = await getVideoInfo(inPath);
    if (!iw || !ih) return res.status(400).json({ error: 'That file does not look like a video.' });
    const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1', inPath], { timeout: 60000 });
    const duration = parseFloat(stdout.trim()) || 0;
    const track = await trackFaces(inPath, 0, Math.max(1, duration), os.tmpdir());
    const filter = await buildLayoutFilter({ ratio, layout, crop, iw, ih, fps, track });
    await run('ffmpeg', ['-i', inPath, '-filter_complex', filter, '-map', '[vout]', '-map', '0:a?',
      '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-crf', '19',
      '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-movflags', '+faststart', '-threads', '1', '-y', outPath],
      { timeout: 10 * 60 * 1000, maxBuffer: 16 * 1024 * 1024 });
    const [W, H] = RATIOS[ratio];
    // Verify the rendered MP4 is exactly the chosen size before sending it.
    const outInfo = await getVideoInfo(outPath);
    if (outInfo.iw !== W || outInfo.ih !== H) {
      throw new Error(`Reframe size mismatch: chose ${ratio} ${W}x${H}, rendered ${outInfo.iw}x${outInfo.ih}`);
    }
    console.log(`[reframe-tool] ${layout}/${ratio}/crop=${crop} ${iw}x${ih} -> ${W}x${H} faceTrack=${track ? track.length : 0}`);
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Disposition', `attachment; filename="snipply-reframe-${ratio.replace(':', 'x')}-${layout}.mp4"`);
    res.setHeader('X-Reframe-Size', `${W}x${H}`);
    res.setHeader('X-Reframe-Ratio', ratio);
    res.setHeader('X-Reframe-Layout', layout);
    res.setHeader('X-Reframe-Crop', crop);
    // Synchronous render (streamed, not stored): unique job ID for tracing;
    // original/generated storage keys are null because nothing is stored.
    res.setHeader('X-Job-Id', crypto.randomUUID());
    res.setHeader('X-Job-Status', 'completed');
    res.setHeader('X-Job-Retry-Counter', '0');
    fs.createReadStream(outPath).pipe(res).on('close', () => {
      fs.rm(inPath, { force: true }, () => {}); fs.rm(outPath, { force: true }, () => {});
    });
  } catch (err) {
    fs.rm(inPath, { force: true }, () => {}); fs.rm(outPath, { force: true }, () => {});
    console.error('[reframe-tool]', err.message.slice(0, 300));
    if (!res.headersSent) res.status(500).json({ error: 'Reframing failed. Try another video file.' });
  }
});

module.exports = router;
