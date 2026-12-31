const { execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const path = require('path');
const run = promisify(execFile);

async function getVideoHeight(filePath) {
  try {
    const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=height', '-of', 'csv=p=0', filePath]);
    const h = parseInt(stdout.trim(), 10);
    return Number.isFinite(h) && h > 0 ? h : 1080;
  } catch {
    return 1080;
  }
}

// Apply the optional studio settings to the finished, captioned clip.
async function renderExtras(input, output, settings, duration, tempDir, musicPath) {
  const filters = [];
  const look = {
    mono: 'hue=s=0',
    contrast: 'eq=contrast=1.15:saturation=1.1',
    soft: 'eq=contrast=0.92:saturation=0.85:brightness=1.05',
    warm: "curves=r='0/0.05 0.5/0.55 1/1':b='0/0 0.5/0.45 1/0.95'",
    cool: 'colorbalance=rs=-0.05:bs=0.08',
    vivid: 'eq=saturation=1.5:contrast=1.1',
    vintage: "curves=r='0/0.1 0.5/0.55 1/0.95':g='0/0.05 0.5/0.5 1/0.92':b='0/0.12 0.5/0.48 1/0.88'",
  }[settings.lookPreset];
  if (look) filters.push(look);
  const videoHeight = await getVideoHeight(input);
  const textFile = (name, value) => {
    const file = path.join(tempDir, name);
    fs.writeFileSync(file, String(value).replace(/[\r\n]+/g, ' ').slice(0, 80), 'utf8');
    // FFmpeg filter paths need escaping even though arguments are passed separately.
    return file.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "'\\''");
  };
  // Handle overlay (@handle) with position, opacity, size, shadow
  const handle = String(settings.handleText || '').trim();
  if (handle) {
    const file = textFile('handle.txt', handle);
    const hx = Number(settings.handlePosition?.x ?? 0.5);
    const hy = Number(settings.handlePosition?.y ?? 0.12);
    const hOpacity = Math.max(0, Math.min(100, Number(settings.handleOpacity ?? 100))) / 100;
    const hSize = Math.max(10, Math.min(60, Number(settings.handleSize ?? 30)));
    const hShadow = Math.max(0, Math.min(100, Number(settings.handleShadow ?? 0))) / 100;
    const fontsize = Math.max(10, Math.round(hSize * (videoHeight / 1080)));
    const shadowColor = hShadow > 0 ? `black@${hShadow.toFixed(2)}` : 'black@0';
    const shadowX = hShadow > 0 ? 2 : 0;
    const shadowY = hShadow > 0 ? 2 : 0;
    filters.push(`drawtext=font='DejaVu Sans':textfile='${file}':expansion=none:fontcolor=white:alpha=${hOpacity}:fontsize=${fontsize}:shadowcolor=${shadowColor}:shadowx=${shadowX}:shadowy=${shadowY}:x=(w*${hx})-text_w/2:y=(h*${hy})-text_h/2`);
  }
  const signature = String(settings.signatureText || '').trim();
  if (signature) {
    const file = textFile('signature.txt', signature);
    filters.push("drawtext=font='DejaVu Sans':textfile='" + file +
      "':expansion=none:fontcolor=white:fontsize=h/35:box=1:boxcolor=black@0.55:boxborderw=10:x=w-tw-w/30:y=h/30");
  }
  const outro = String(settings.outroText || '').trim();
  if (outro) {
    const file = textFile('outro.txt', outro);
    const start = Math.max(0, duration - 2).toFixed(3);
    filters.push("drawbox=x=0:y=0:w=iw:h=ih:color=black@0.85:t=fill:enable='gte(t," + start + ")'");
    filters.push("drawtext=font='DejaVu Sans':textfile='" + file +
      "':expansion=none:fontcolor=white:fontsize=h/22:x=(w-tw)/2:y=(h-th)/2:enable='gte(t," + start + ")'");
  }
  if (!filters.length && !musicPath) return false;
  const args = ['-y', '-i', input];
  if (musicPath) args.push('-stream_loop', '-1', '-i', musicPath);
  if (filters.length) args.push('-vf', filters.join(','));
  args.push('-map', '0:v:0');
  if (musicPath) {
    const { stdout } = await run('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=index', '-of', 'csv=p=0', input]);
    const audio = stdout.trim()
      ? '[1:a]volume=0.18[m];[0:a][m]amix=inputs=2:duration=first:normalize=0[a]'
      : '[1:a]volume=0.18[a]';
    args.push('-filter_complex', audio, '-map', '[a]');
  } else {
    args.push('-map', '0:a?');
  }
  args.push('-t', String(duration), '-c:v', 'libx264', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
    '-preset', 'veryfast', '-crf', '20',
    // No music mix = copy audio untouched instead of a lossy re-encode.
    ...(musicPath ? ['-c:a', 'aac', '-b:a', '160k', '-ar', '48000'] : ['-c:a', 'copy']),
    '-movflags', '+faststart', '-threads', '1', output);
  await run('ffmpeg', args, { timeout: 10 * 60 * 1000, maxBuffer: 8 * 1024 * 1024 });
  return true;
}

module.exports = { renderExtras };
