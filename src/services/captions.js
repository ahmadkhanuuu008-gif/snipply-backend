// ASS caption generation + burning via ffmpeg/libass
const { exec } = require('child_process');
const { promisify } = require('util');
const execAsync = promisify(exec);
const fs = require('fs');
const { getAspectDimensions } = require('./ffmpeg');

// Group whisper words into readable caption lines (max ~4 words / 18 chars)
function groupWords(words, maxWords = 4, maxChars = 18) {
  const lines = [];
  let cur = [];
  let chars = 0;
  for (const w of words) {
    const word = (w.word || '').trim();
    if (!word) continue;
    if (cur.length >= maxWords || chars + word.length + 1 > maxChars) {
      lines.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push({ word, start: w.start, end: w.end });
    chars += word.length + 1;
  }
  if (cur.length) lines.push(cur);
  return lines;
}

// #RRGGBB + opacity(0-100) → ASS colour (&HAABBGGRR, AA 00 = opaque)
function hexToAss(hex, opacity = 100) {
  const o = Math.min(100, Math.max(0, Number(opacity)));
  const alpha = Math.round(255 - (o / 100) * 255);
  const m = /^#?([0-9a-fA-F]{6})$/.exec(String(hex || '').trim());
  const rgb = m ? m[1] : 'ffffff';
  const rr = rgb.slice(0, 2);
  const gg = rgb.slice(2, 4);
  const bb = rgb.slice(4, 6);
  const a = alpha.toString(16).padStart(2, '0');
  return `&H${a}${bb}${gg}${rr}`.toUpperCase();
}

// Fallback text colour inferred from the chosen caption style name
function styleFallbackColor(name = '') {
  const n = String(name).toLowerCase();
  if (n.includes('yellow') || n.includes('gold')) return '#facc15';
  if (n.includes('green') || n.includes('lime') || n.includes('neon')) return '#22c55e';
  if (n.includes('pink')) return '#f472b6';
  if (n.includes('cyan') || n.includes('teal')) return '#22d3ee';
  if (n.includes('orange')) return '#fb923c';
  if (n.includes('red')) return '#ef4444';
  return '#ffffff';
}

const clampNum = (v, min, max, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

// Build an .ass subtitle file covering only [start, end] (clip-local timing).
// `style` carries Clip Settings:
//   { textColor, highlightColor, font, captionSize, captionOpacity, aspectRatio, captionStyle }
function buildAssFile(destPath, whisperData, start, end, style = {}) {
  const words = Array.isArray(whisperData?.words) ? whisperData.words : [];
  const segments = Array.isArray(whisperData?.segments) ? whisperData.segments : [];

  let events = [];
  if (words.length > 0) {
    const inRange = words.filter((w) => (w.end ?? 0) > start && (w.start ?? 0) < end);
    const lines = groupWords(inRange);
    events = lines.map((line) => ({
      start: Math.max(0, line[0].start - start),
      end: Math.min(end - start, line[line.length - 1].end - start),
      text: line.map((l) => l.word).join(' '),
    }));
  } else if (segments.length > 0) {
    // Fallback to segment-level captions, split long segments into 2 lines
    events = segments
      .filter((s) => (s.end ?? 0) > start && (s.start ?? 0) < end)
      .map((s) => {
        let t = (s.text || '').trim();
        let t2 = '';
        if (t.length > 40) {
          const mid = Math.floor(t.length / 2);
          const space = t.lastIndexOf(' ', mid);
          const cut = space > mid * 0.4 ? space : t.indexOf(' ', mid) === -1 ? mid : t.indexOf(' ', mid);
          t2 = t.slice(cut).trim();
          t = t.slice(0, cut).trim();
        }
        return { text: t, text2: t2, s: Math.max(0, s.start - start), e: Math.min(end - start, s.end - start) };
      })
      .flatMap((s) => {
        const dur = Math.max(0.3, (s.e - s.s) / (s.text2 ? 2 : 1));
        const out = [{ start: s.s, end: s.s + dur, text: s.text }];
        if (s.text2) out.push({ start: s.s + dur, end: s.e, text: s.text2 });
        return out;
      });
  }

  // Drop empty / zero-duration events
  events = events.filter((e) => e.text && e.end > e.start && e.end - e.start >= 0.08);

  if (events.length === 0) return null;

  // ── Resolve style from Clip Settings ────────────────────────────────────────
  const ratio = style.aspectRatio || '9:16';
  const { w: playW, h: playH } = getAspectDimensions(ratio);
  const scale = playH / 1280;

  const captionSize = clampNum(style.captionSize, 20, 100, 40);
  const captionOpacity = clampNum(style.captionOpacity, 0, 100, 100);
  const baseFont = String(style.font || 'DejaVu Sans').replace(/[',]/g, ' ').trim() || 'DejaVu Sans';
  const textColor = style.textColor || styleFallbackColor(style.captionStyle);
  const highlightColor = style.highlightColor || null;

  const primary = hexToAss(textColor, captionOpacity);
  const highlight = highlightColor ? hexToAss(highlightColor, captionOpacity) : null;
  const outlineCol = hexToAss('#000000', Math.min(100, captionOpacity));

  const fontSize = Math.max(12, Math.round(45 * (captionSize / 40) * scale));
  const fontSizeBox = fontSize + Math.max(1, Math.round(2 * scale));
  const outline = Math.max(2, Math.round(5 * scale));
  const shadow = Math.max(1, Math.round(2 * scale));
  const marginH = Math.round(60 * (playW / 720));
  const marginV = Math.round(300 * scale);

  const fmt = (sec) => {
    const s = Math.max(0, sec);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec2 = Math.floor(s % 60);
    const cs = Math.floor((s % 1) * 100);
    return `${h}:${String(m).padStart(2, '0')}:${String(sec2).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
  };

  const header = `[Script Info]
Title: Snipply Captions
ScriptType: v4.00+
PlayResX: ${playW}
PlayResY: ${playH}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Snipply,${baseFont},${fontSize},${primary},&H00000000,${outlineCol},&H7F000000,-1,0,0,0,100,100,2,0,3,${outline},${shadow},2,${marginH},${marginH},${marginV},1
Style: SnipplyBox,${baseFont},${fontSizeBox},${primary},&H00000000,${outlineCol},&HC8000000,-1,0,0,0,100,100,2,0,1,${outline},${shadow},2,${marginH},${marginH},${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const body = events
    .map((e) => {
      let text = e.text.replace(/\n/g, ' ');
      // Emphasise the first word of each line with the highlight colour
      if (highlight && highlight !== primary) {
        const parts = text.split(/\s+/);
        if (parts.length > 1) {
          text = `{\\1c${highlight}&}${parts[0]}{\\1c${primary}&}${parts.slice(1).join(' ')}`;
        }
      }
      return `Dialogue: 0,${fmt(e.start)},${fmt(e.end)},SnipplyBox,,0,0,0,,{\\fad(90,90)}${text}`;
    })
    .join('\n');

  fs.writeFileSync(destPath, header + body + '\n', 'utf8');
  return destPath;
}

// Burn an .ass file into a video
async function burnCaptions(inputPath, assPath, outputPath) {
  await execAsync(
    // eslint-disable-next-line max-len
    `ffmpeg -i "${inputPath}" -vf "ass=${assPath}" -c:v libx264 -preset veryfast -crf 23 -c:a copy -movflags +faststart "${outputPath}" -y`,
    { timeout: 10 * 60 * 1000 }
  );
  return outputPath;
}

module.exports = { buildAssFile, burnCaptions, groupWords };
