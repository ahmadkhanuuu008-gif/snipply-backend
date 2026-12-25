// ASS caption generation + burning via ffmpeg/libass.
// Supports the full caption settings block: style templates, translation,
// size/opacity/shadow, explicit x/y placement, background none|box|word and
// entry effects none|pop|letter_pop|glow|fade_in|fade_out|flicker|glitter.
const fs = require('fs');
const path = require('path');
const { runFfmpeg, getAspectDimensions } = require('./ffmpeg');
const { resolveCaptionStyle } = require('./captionStyles');

// ── word grouping ────────────────────────────────────────────────────────────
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

// ── entry effects ────────────────────────────────────────────────────────────
// Returns the ASS override prefix for an event. `step` = word-step index.
function effectPrefix(effect, step, hasHighlight2) {
  switch (effect) {
    case 'pop':
      return step === 0
        ? '{\\fscx82\\fscy82\\t(0,140,\\fscx100\\fscy100)}'
        : '{\\fad(40,30)}';
    case 'letter_pop':
      // every word pops as it activates (reads as letter-by-letter pop)
      return '{\\fscx84\\fscy84\\t(0,120,\\fscx100\\fscy100)}';
    case 'glow':
      return '{\\blur2}';
    case 'fade_in':
      return '{\\fad(260,0)}';
    case 'fade_out':
      return '{\\fad(0,260)}';
    case 'flicker':
      return '{\\alpha&H55&\\t(0,70,\\alpha&H00&)\\t(70,150,\\alpha&H55&)\\t(150,230,\\alpha&H00&)}';
    case 'glitter':
      // sparkle: quick twinkle + colour flips between highlight colours
      return '{\\blur1\\fscx106\\fscy106\\t(0,110,\\fscx100\\fscy100)}';
    default:
      return null; // → template default entry
  }
}

// ── rough text metrics (for per-word box placement) ─────────────────────────
function charEm(ch) {
  if (/[iljtI.,'!|;:\s]/.test(ch)) return 0.3;
  if (/[fFr(){}\[\]"-]/.test(ch)) return 0.38;
  if (/[MW@%&]/.test(ch)) return 0.92;
  if (/[A-Z]/.test(ch)) return 0.66;
  if (/[mwbkg]/.test(ch)) return 0.8;
  if (/[぀-ヿ一-鿿가-힯؀-ۿ]/.test(ch)) return 1.0;
  return 0.54;
}
const textWidthEm = (s) => [...String(s)].reduce((sum, ch) => sum + charEm(ch), 0);

/**
 * Build an .ass subtitle file covering only [start,end] (clip-local timing).
 * `style` carries validated Clip Settings — see settingsSchema.js.
 */
function buildAssFile(destPath, whisperData, start, end, style = {}) {
  const words = Array.isArray(whisperData?.words) ? whisperData.words : [];
  const segments = Array.isArray(whisperData?.segments) ? whisperData.segments : [];
  const translations = style.translations && typeof style.translations === 'object' ? style.translations : null;

  const tpl = resolveCaptionStyle(style.captionStyle);
  const perWord = Boolean(tpl) && !translations; // translated lines can't map word-by-word

  let events = [];
  if (words.length > 0) {
    const inRange = words.filter((w) => (w.end ?? 0) > start && (w.start ?? 0) < end);
    const lines = groupWords(inRange, tpl ? tpl.per : 4, tpl && tpl.per > 4 ? 42 : 18);
    events = lines.map((line) => {
      const text = line.map((l) => l.word).join(' ');
      return {
        start: Math.max(0, line[0].start - start),
        end: Math.min(end - start, line[line.length - 1].end - start),
        text,
        translated: translations ? (translations[text] || null) : null,
        words: line.map((l) => ({
          word: l.word,
          start: Math.max(0, l.start - start),
          end: Math.min(end - start, l.end - start),
        })),
      };
    });
  } else if (segments.length > 0) {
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
        const tr = translations ? (translations[t] || null) : null;
        return { text: t, text2: tr ? null : t2, translated: tr, s: Math.max(0, s.start - start), e: Math.min(end - start, s.end - start) };
      })
      .flatMap((s) => {
        const dur = Math.max(0.3, (s.e - s.s) / (s.text2 ? 2 : 1));
        const out = [{ start: s.s, end: s.s + dur, text: s.text, translated: s.translated }];
        if (s.text2) out.push({ start: s.s + dur, end: s.e, text: s.text2, translated: null });
        return out;
      });
  }

  events = events.filter((e) => (e.translated || e.text) && e.end > e.start && e.end - e.start >= 0.08);
  if (events.length === 0) return null;

  // ── resolve style ─────────────────────────────────────────────────────────
  const ratio = style.aspectRatio || '9:16';
  const { w: playW, h: playH } = getAspectDimensions(ratio, style.exportSize);
  const scale = playH / 1280;

  const captionSize = clampNum(style.captionSize, 20, 100, 40);
  const captionOpacity = clampNum(style.captionOpacity, 0, 100, 100);
  const captionShadow = clampNum(style.captionShadow, 0, 100, 0);
  const baseFont = String(style.font || (tpl && tpl.font) || 'DejaVu Sans').replace(/[',]/g, ' ').trim() || 'DejaVu Sans';
  const textColor = style.textColor || (tpl ? '#ffffff' : styleFallbackColor(style.captionStyle));
  const highlightColor = style.highlightColor || (tpl && tpl.hi) || null;
  const highlight2Color = style.highlight2Color || (tpl && tpl.hi2) || highlightColor;
  const background = ['none', 'box', 'word'].includes(style.captionBackground)
    ? style.captionBackground
    : (tpl && (tpl.box || tpl.pill) ? 'box' : 'none');
  const effect = ['none', 'pop', 'letter_pop', 'glow', 'fade_in', 'fade_out', 'flicker', 'glitter'].includes(style.captionEffect)
    ? style.captionEffect
    : 'none';

  const primary = hexToAss(textColor, captionOpacity);
  const highlight = highlightColor ? hexToAss(highlightColor, captionOpacity) : null;
  const highlight2 = highlight2Color ? hexToAss(highlight2Color, captionOpacity) : highlight;

  // explicit placement (0-1 fractions) → \an5\pos; otherwise classic margins
  const hasPos = (style.captionX !== null && style.captionX !== undefined)
    || (style.captionY !== null && style.captionY !== undefined);
  const cx = hasPos ? Math.round((style.captionX ?? 0.5) * playW) : Math.round(playW / 2);
  const cy = hasPos ? Math.round((style.captionY ?? 0.78) * playH) : 0; // 0 → margin mode

  const boxBg = background === 'box' || background === 'word';
  const outlineCol = tpl && tpl.box && background === 'box' ? hexToAss(tpl.hi, 100)
    : boxBg ? hexToAss('#000000', Math.min(100, captionOpacity))
    : hexToAss('#000000', Math.min(100, captionOpacity));
  const backCol = tpl && tpl.box && background === 'box' ? hexToAss(tpl.hi, 100)
    : boxBg ? hexToAss('#000000', Math.min(100, captionOpacity) * 0.62)
    : '&H7F000000';

  const fontSize = Math.max(12, Math.round(45 * (captionSize / 40) * scale * (tpl && tpl.scale ? tpl.scale : 1)));
  const fontSizeBox = fontSize + Math.max(1, Math.round(2 * scale));
  const outline = Math.max(2, Math.round(5 * scale));
  const shadow = Math.round((captionShadow / 100) * 7 * scale);
  const marginH = hasPos ? 0 : Math.round(60 * (playW / 720));
  const marginV = hasPos ? 0 : Math.round(300 * scale);
  const borderStyle = boxBg ? 3 : 1;

  const fmt = (sec) => {
    const s = Math.max(0, sec);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec2 = Math.floor(s % 60);
    const cs = Math.floor((s % 1) * 100);
    return `${h}:${String(m).padStart(2, '0')}:${String(sec2).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
  };

  const styleLine = (name, size, extra = {}) => {
    const bold = extra.bold !== undefined ? extra.bold : (tpl && tpl.bold === false ? 0 : -1);
    const bs = extra.borderStyle ?? borderStyle;
    const oc = extra.outlineCol ?? outlineCol;
    const bc = extra.backCol ?? backCol;
    const out = extra.outline ?? outline;
    const sh = extra.shadow ?? shadow;
    const ml = extra.marginH ?? marginH;
    const mv = extra.marginV ?? marginV;
    const al = extra.alignment ?? 2;
    const pc = extra.primary ?? primary;
    const sc = extra.secondary ?? (highlight || primary);
    return `Style: ${name},${baseFont},${size},${pc},${sc},${oc},${bc},${bold},0,0,0,100,100,${tpl && tpl.spacing ? Math.round(size * tpl.spacing) : 2},0,${bs},${out},${sh},${al},${ml},${ml},${mv},1`;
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
${styleLine('Snipply', fontSize)}
${styleLine('SnipplyBox', fontSizeBox)}
${styleLine('SnipplyWord', fontSize, {
    borderStyle: 3,
    outlineCol: highlight ? hexToAss(highlightColor, 100) : hexToAss('#ffffff', 100),
    backCol: highlight ? hexToAss(highlightColor, 100) : hexToAss('#ffffff', 100),
    primary: tpl && tpl.boxText ? hexToAss(tpl.boxText, captionOpacity) : hexToAss('#000000', captionOpacity),
    secondary: tpl && tpl.boxText ? hexToAss(tpl.boxText, captionOpacity) : hexToAss('#000000', captionOpacity),
    outline: 0,
    shadow: 0,
    marginH: 0,
    marginV: 0,
    alignment: 5,
  })}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const esc = (s) => String(s).replace(/[{}]/g, '').replace(/\n/g, ' ');
  const caseWord = (w) => (tpl && tpl.upper ? w.toUpperCase() : tpl && tpl.lower ? w.toLowerCase() : w);
  const posPrefix = hasPos ? `\\an5\\pos(${cx},${cy || Math.round(playH - marginV - fontSize * 0.5)})` : '';
  const dialogues = [];

  const applyTranslation = (e) => (e.translated || e.text);

  // ── per-word rendering (template + no translation) ────────────────────────
  if (perWord && Array.isArray(events[0]?.words) && events[0].words.length) {
    for (const e of events) {
      e.words.forEach((w, i) => {
        const stepStart = i === 0 ? e.start : Math.max(e.start, w.start);
        const stepEnd = i + 1 < e.words.length ? Math.max(stepStart + 0.05, e.words[i + 1].start) : e.end;
        if (stepEnd <= stepStart) return;
        const eff = effectPrefix(effect, i);
        const entry = eff || (tpl.entry === 'fade' ? '{\\fad(120,60)}' : tpl.entry === 'pop' && i === 0 ? '{\\fscx80\\fscy80\\t(0,140,\\fscx100\\fscy100)}' : '{\\fad(60,40)}');
        const tilt = tpl.tilt ? `{\\frz${(dialogues.length % 3) - 1}}` : '';
        const glitterFlip = effect === 'glitter' && highlight2 && i % 2 === 1;

        const parts = e.words.map((x, j) => {
          const word = esc(caseWord(x.word));
          if (tpl.reveal && j > i) return `{\\alpha&HFF&}${word}{\\alpha&H00&}`;
          if (j === i) {
            const col = tpl.box ? hexToAss(tpl.boxText || '#000000', captionOpacity) : (glitterFlip && highlight2 ? highlight2 : highlight) || primary;
            const sc = tpl.activeScale ? Math.round(100 * (1 + tpl.activeScale)) : 100;
            const wipe = tpl.wipe ? `\\kf${Math.max(1, Math.round((w.end - w.start) * 100))}` : '';
            return `{\\1c${col}&\\fscx${sc}\\fscy${sc}${wipe}}${word}{\\1c${primary}&\\fscx100\\fscy100}`;
          }
          if (/^\$?\d/.test(x.word) && highlight2) return `{\\1c${highlight2}&}${word}{\\1c${primary}&}`;
          if (tpl.dim && j > i) return `{\\alpha&H8C&}${word}{\\alpha&H00&}`;
          if (tpl.wipe && j < i) return `{\\1c${highlight}&}${word}{\\1c${primary}&}`;
          return word;
        });

        dialogues.push(`Dialogue: 0,${fmt(stepStart)},${fmt(stepEnd)},Snipply,,0,0,0,,${posPrefix}${entry}${tilt}${parts.join(' ')}`);

        // word background: box behind the ACTIVE word only (estimated metrics)
        if (background === 'word' && highlight) {
          const before = e.words.slice(0, i).map((x) => x.word + ' ').join('');
          const total = textWidthEm(e.words.map((x) => x.word).join(' ')) * fontSize;
          const xStart = (hasPos ? cx : playW / 2) - total / 2;
          const wx = Math.round(xStart + textWidthEm(before) * fontSize + (textWidthEm(w.word) * fontSize) / 2);
          const wy = hasPos ? cy : Math.round(playH - marginV - fontSize * 0.5);
          dialogues.push(`Dialogue: 1,${fmt(stepStart)},${fmt(stepEnd)},SnipplyWord,,0,0,0,,{\\pos(${wx},${wy})}${esc(caseWord(w.word))}`);
        }
      });
    }
  } else {
    // ── line-level rendering (segments, or translated captions) ─────────────
    for (const e of events) {
      let text = esc(applyTranslation(e));
      const eff = effectPrefix(effect, 0);
      const entry = eff || '{\\fad(90,90)}';
      const useBoxStyle = boxBg;
      const styleName = useBoxStyle ? 'SnipplyBox' : 'Snipply';
      if (highlight && highlight !== primary && !useBoxStyle) {
        const parts = text.split(/\s+/);
        if (parts.length > 1) {
          text = `{\\1c${highlight}&}${parts[0]}{\\1c${primary}&} ${parts.slice(1).join(' ')}`;
        } else {
          text = `{\\1c${highlight}&}${text}{\\1c${primary}&}`;
        }
      }
      dialogues.push(`Dialogue: 0,${fmt(e.start)},${fmt(e.end)},${styleName},,0,0,0,,${posPrefix}${entry}${text}`);
    }
  }

  fs.writeFileSync(destPath, header + dialogues.join('\n') + '\n', 'utf8');
  return destPath;
}

// Burn an .ass file into a video (relative paths + cwd → no quoting pitfalls)
async function burnCaptions(inputPath, assPath, outputPath) {
  const dir = path.dirname(outputPath);
  const rel = (p) => {
    const r = path.relative(dir, p);
    if (r && !r.startsWith('..') && !path.isAbsolute(r)) return r.replace(/\\/g, '/');
    return String(p).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
  };
  await runFfmpeg([
    '-i', rel(inputPath),
    '-vf', `ass=filename='${rel(assPath)}'`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
    '-c:a', 'copy', '-movflags', '+faststart', '-threads', '2',
    rel(outputPath),
  ], { cwd: dir, timeout: 10 * 60 * 1000 });
  return outputPath;
}

module.exports = { buildAssFile, burnCaptions, groupWords };
