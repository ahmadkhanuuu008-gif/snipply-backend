const { exec } = require('child_process');
const { promisify } = require('util');
const execAsync = promisify(exec);
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');

// ── Strategy 1: yt-dlp with modern player clients ────────────────────────────
// Hardcoded cookie strings are long-expired and only trigger harder bot
// checks; cookies are now opt-in via the YOUTUBE_COOKIES env var (a raw
// "Cookie: ..." header value) for users who want to bring their own session.
async function tryYtDlp(url, targetDir) {
  const base = [
    '-f', 'bv*[ext=mp4][vcodec^=avc1][height<=720]+ba[ext=m4a]/b[height<=720]/b',
    '--no-playlist', '--no-warnings', '-N', '4',
    '--merge-output-format', 'mp4',
    '--socket-timeout', '20',
    '-o', path.join(targetDir, 'video.%(ext)s'),
    '--add-header', 'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    '--add-header', 'Accept-Language: en-US,en;q=0.9',
    '--force-ipv4',
  ];
  if (process.env.YOUTUBE_COOKIES) {
    base.push('--add-header', `Cookie: ${process.env.YOUTUBE_COOKIES}`);
  }

  // First try yt-dlp's default client stack (it handles PO tokens itself on
  // recent builds), then common fallbacks for datacenter-IP bot checks.
  const attempts = [
    base,
    [...base, '--extractor-args', 'youtube:player_client=tv'],
    [...base, '--extractor-args', 'youtube:player_client=web_safari'],
    [...base, '--extractor-args', 'youtube:player_client=mweb'],
  ];

  let lastErr = null;
  for (const args of attempts) {
    try {
      const { stderr } = await execAsync(`yt-dlp ${args.map(quote).join(' ')} ${quote(url)}`, {
        timeout: 12 * 60 * 1000,
        maxBuffer: 32 * 1024 * 1024,
      });
      lastErr = stderr ? stderr.slice(-400) : null;
      const found = fs.readdirSync(targetDir).filter((f) => /^video\.\w+$/.test(f) && !f.includes('.part'));
      if (found.length > 0) return targetDir;
    } catch (err) {
      lastErr = err.stderr ? String(err.stderr).slice(-400) : err.message;
      console.log(`[yt-dlp] attempt failed: ${lastErr.slice(0, 120)}`);
    }
  }
  throw new Error(`yt-dlp failed: ${lastErr || 'unknown error'}`);
}

// ── Strategy 2: Invidious API fallback (best-effort; override via env) ───────
// Public instances come and go — set INVIDIOUS_INSTANCES (comma-separated
// base URLs) to pin known-good ones for your deployment.
const invidiousInstances = (process.env.INVIDIOUS_INSTANCES
  ? process.env.INVIDIOUS_INSTANCES.split(',').map((s) => s.trim()).filter(Boolean)
  : [
      'https://inv.nadeko.net',
      'https://invidious.nerdvpn.de',
      'https://yewtu.be',
      'https://invidious.f5.si',
    ]);

async function tryInvidious(url, targetDir) {
  const videoId = getYouTubeVideoId(url);
  if (!videoId) throw new Error('Could not extract video ID');

  for (const instance of invidiousInstances) {
    try {
      // Get video info
      const info = await fetchJson(`${instance}/api/v1/videos/${videoId}`);
      if (!info) continue;

      // Find a video stream URL (prefer mp4, 720p or lower)
      let streamUrl = null;
      if (info.formatStreams) {
        const mp4Streams = info.formatStreams.filter((s) => s.container === 'mp4' || s.type?.includes('mp4'));
        if (mp4Streams.length > 0) {
          streamUrl = mp4Streams.sort((a, b) => (b.quality || 0) - (a.quality || 0))[0]?.url;
        }
      }
      if (!streamUrl && info.adaptiveFormats) {
        const videoFormats = info.adaptiveFormats.filter((f) => f.type?.startsWith('video/'));
        if (videoFormats.length > 0) {
          streamUrl = videoFormats.sort((a, b) => (b.quality || 0) - (a.quality || 0))[0]?.url;
        }
      }

      if (!streamUrl) continue;

      // Download the video
      const outputPath = path.join(targetDir, 'video.mp4');
      await downloadFile(streamUrl, outputPath);
      if (fs.existsSync(outputPath) && fs.statSync(outputPath).size > 100000) {
        return targetDir;
      }
    } catch (err) {
      console.log(`[invidious] ${instance} failed: ${err.message.slice(0, 120)}`);
    }
  }
  throw new Error('All Invidious instances failed');
}

// ── Strategy 3: Cobalt API fallback ───────────────────────────────────────────
// The old public /api/json endpoint now requires auth. Configure a cobalt
// instance with COBALT_API_URL (and COBALT_API_KEY if it needs one).
async function tryCobalt(url, targetDir) {
  const videoId = getYouTubeVideoId(url);
  if (!videoId) throw new Error('Could not extract video ID');

  const apiBase = (process.env.COBALT_API_URL || 'https://api.cobalt.tools/').replace(/\/+$/, '/');
  const headers = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
  };
  if (process.env.COBALT_API_KEY) {
    headers['Authorization'] = `Api-Key ${process.env.COBALT_API_KEY}`;
  }

  const response = await fetch(`${apiBase}`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      url: `https://youtube.com/watch?v=${videoId}`,
      videoQuality: '720',
      filenameStyle: 'basic',
    }),
  });

  if (!response.ok) throw new Error(`Cobalt API returned ${response.status}`);

  const data = await response.json();
  if (data.status === 'error') {
    const code = data.error?.code || data.text || 'unknown';
    throw new Error(`Cobalt error: ${code}`);
  }
  if (data.status !== 'stream' && data.status !== 'redirect' && data.status !== 'tunnel') {
    throw new Error(`Cobalt returned status: ${data.status}`);
  }

  const streamUrl = data.url || data.tunnel?.[0]?.url;
  if (!streamUrl) throw new Error('Cobalt did not return a download URL');

  const outputPath = path.join(targetDir, 'video.mp4');
  await downloadFile(streamUrl, outputPath);
  if (fs.existsSync(outputPath) && fs.statSync(outputPath).size > 100000) {
    return targetDir;
  }
  throw new Error('Cobalt download produced empty file');
}

// ── Main download function with fallback chain ───────────────────────────────
async function downloadYouTubeVideoDir(url, targetDir) {
  const errors = [];

  // Strategy 1: yt-dlp
  try {
    await tryYtDlp(url, targetDir);
    const found = fs.readdirSync(targetDir).filter((f) => /^video\.\w+$/.test(f) && !f.includes('.part'));
    if (found.length > 0) return targetDir;
  } catch (e) {
    errors.push(`yt-dlp: ${e.message}`);
    console.log(`[youtube] yt-dlp failed: ${e.message.slice(0, 200)}`);
  }

  // Strategy 2: Invidious
  try {
    await tryInvidious(url, targetDir);
    const found = fs.readdirSync(targetDir).filter((f) => /^video\.\w+$/.test(f) && !f.includes('.part'));
    if (found.length > 0) return targetDir;
  } catch (e) {
    errors.push(`invidious: ${e.message}`);
    console.log(`[youtube] invidious failed: ${e.message.slice(0, 200)}`);
  }

  // Strategy 3: Cobalt
  try {
    await tryCobalt(url, targetDir);
    const found = fs.readdirSync(targetDir).filter((f) => /^video\.\w+$/.test(f) && !f.includes('.part'));
    if (found.length > 0) return targetDir;
  } catch (e) {
    errors.push(`cobalt: ${e.message}`);
    console.log(`[youtube] cobalt failed: ${e.message.slice(0, 200)}`);
  }

  throw new Error(`Could not download this YouTube video (${errors.join(' | ').slice(0, 500)}). YouTube often blocks server IPs — try uploading the video file instead.`);
}

// ── Helpers ──────────────────────────────────────────────────────────────────
function getYouTubeVideoId(url) {
  const patterns = [
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/v\/)([a-zA-Z0-9_-]{11})/,
    /youtube\.com\/shorts\/([a-zA-Z0-9_-]{11})/,
  ];
  for (const pattern of patterns) {
    const match = url.match(pattern);
    if (match) return match[1];
  }
  return null;
}

// Fast title lookup via YouTube's public oEmbed endpoint (no yt-dlp, no
// cookies — safe to call on the request path for draft creation).
async function getYouTubeTitle(url) {
  const videoId = getYouTubeVideoId(url);
  if (!videoId) return 'YouTube Video';
  try {
    const watchUrl = encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`);
    const data = await fetchJson(`https://www.youtube.com/oembed?url=${watchUrl}&format=json`);
    if (data?.title) return String(data.title).slice(0, 200);
  } catch (err) {
    console.log(`[youtube] oembed title failed: ${err.message.slice(0, 120)}`);
  }
  return 'YouTube Video';
}

async function downloadYouTubeVideo(url, outputPath) {
  const dir = await downloadYouTubeVideoDir(url, path.dirname(outputPath));
  const f = fs.readdirSync(dir).find((x) => /^video\.\w+$/.test(x));
  if (!f) throw new Error('No video file found after download');
  return path.join(dir, f);
}

// HTTP helpers
function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http;
    const req = mod.get(url, { timeout: 15000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return fetchJson(res.headers.location).then(resolve).catch(reject);
      }
      if (res.statusCode >= 400) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('timeout')); });
  });
}

function downloadFile(url, dest) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http;
    const file = fs.createWriteStream(dest);
    const req = mod.get(url, { timeout: 120000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        file.close();
        fs.unlinkSync(dest);
        return downloadFile(res.headers.location, dest).then(resolve).catch(reject);
      }
      if (res.statusCode >= 400) {
        file.close();
        fs.unlinkSync(dest);
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      res.pipe(file);
      file.on('finish', () => { file.close(); resolve(); });
    });
    req.on('error', (err) => { file.close(); try { fs.unlinkSync(dest); } catch {} reject(err); });
    req.on('timeout', () => { req.destroy(); file.close(); try { fs.unlinkSync(dest); } catch {} reject(new Error('download timeout')); });
  });
}

function quote(s) {
  if (typeof s !== 'string') return String(s);
  return `"${s.replace(/(["$`\\])/g, '\\$1')}"`;
}

module.exports = { downloadYouTubeVideo, downloadYouTubeVideoDir, getYouTubeVideoId, getYouTubeTitle };
