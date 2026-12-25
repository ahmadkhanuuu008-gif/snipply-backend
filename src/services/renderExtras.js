const { execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const path = require('path');
const run = promisify(execFile);

// Apply the optional studio settings to the finished, captioned clip.
async function renderExtras(input, output, settings, duration, tempDir, musicPath) {
  const filters = [];
  const look = {
    mono: 'hue=s=0',
    contrast: 'eq=contrast=1.12:saturation=1.08',
    soft: 'eq=contrast=0.94:saturation=0.9',
  }[settings.lookPreset];
  if (look) filters.push(look);
  const textFile = (name, value) => {
    const file = path.join(tempDir, name);
    fs.writeFileSync(file, String(value).replace(/[\r\n]+/g, ' ').slice(0, 80), 'utf8');
    // FFmpeg filter paths need escaping even though arguments are passed separately.
    return file.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "'\\''");
  };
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
  args.push('-t', String(duration), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
    '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', output);
  await run('ffmpeg', args, { timeout: 10 * 60 * 1000, maxBuffer: 8 * 1024 * 1024 });
  return true;
}

module.exports = { renderExtras };
