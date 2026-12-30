// ASS caption generation + burning via ffmpeg/libass.
// Supports 45+ caption styles, 20 animations, per-style customize,
// auto hook (viral hook first 3s / headline whole video).
const { exec } = require('child_process');
const { promisify } = require('util');
const execAsync = promisify(exec);
const fs = require('fs');
const { getAspectDimensions } = require('./ffmpeg');
const { resolveCaptionStyle, applyCustomize, CAPTION_FONTS } = require('./captionStyles');

function groupWords(words, maxWords = 4, maxChars = 18) {
  const lines = []; let cur = []; let chars = 0;
  for (const w of words) {
    const word = (w.word || '').trim();
    if (!word) continue;
    if (cur.length && (cur.length >= maxWords || chars + word.length + 1 > maxChars)) {
      lines.push(cur); cur = []; chars = 0;
    }
    cur.push({ word, start: w.start, end: w.end });
    chars += word.length + 1;
  }
  if (cur.length) lines.push(cur);
  return lines;
}

function hexToAss(hex, opacity = 100) {
  const o = Math.min(100, Math.max(0, Number(opacity)));
  const alpha = Math.round(255 - (o / 100) * 255);
  const m = /^#?([0-9a-fA-F]{6})$/.exec(String(hex || '').trim());
  const rgb = m ? m[1] : 'ffffff';
  const a = alpha.toString(16).padStart(2, '0');
  return `&H${a}${rgb.slice(4, 6)}${rgb.slice(2, 4)}${rgb.slice(0, 2)}`.toUpperCase();
}
const clampNum = (v, min, max, fb) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fb;
};
const fmt = (sec) => {
  const cs = Math.round(Math.max(0, sec) * 100); // round, don't floor: word timing stays accurate
  const s = Math.floor(cs / 100);
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:` +
    `${String(s % 60).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};
const esc = (s) => String(s).replace(/[{}]/g, '').replace(/\n/g, ' ');

// Entry animation tag — smooth eased approximations (clean-room).
// ASS notes that matter for smoothness/accuracy:
//  * \move() takes ABSOLUTE PlayRes coordinates, not relative offsets.
//    The old tags used \move(-60,0,0,0), which flew the caption in from
//    the top-left corner. Moves are now computed around the caption centre.
//  * \t(t1,t2,accel,tags): accel < 1 = ease-out (fast start, soft landing),
//    accel > 1 = ease-in. Plain \t is linear and looks stepped/mechanical.
//  * The line-entry animation runs ONCE, on the first word of the line.
//    Later word steps get no \fad (that flickered the whole line on every
//    spoken word); instead the active word itself transitions smoothly
//    (see activeTag below), exactly one highlighted word at a time.
function entryTag(anim, isFirst, seed = 0, cx = 360, cy = 900) {
  if (!isFirst) return '';
  const mv = (dx, dy, ms) => `\\move(${Math.round(cx + dx)},${Math.round(cy + dy)},${Math.round(cx)},${Math.round(cy)},0,${ms})`;
  switch (anim) {
    case 'none': return '';
    case 'bounce': return '{\\fscy62\\t(0,150,0.55,\\fscy114)\\t(150,270,0.7,\\fscy100)}';
    case 'seamless-bounce': return `{${mv(0, 26, 240)}\\fad(50,0)}`;
    case 'pop': return '{\\fscx68\\fscy68\\alpha&H70&\\t(0,130,0.5,\\fscx106\\fscy106\\alpha&H00&)\\t(130,220,0.7,\\fscx100\\fscy100)}';
    case 'scale': case 'grow': return '{\\fscx62\\fscy62\\alpha&H60&\\t(0,240,0.45,\\fscx100\\fscy100\\alpha&H00&)}';
    case 'slide-left': return `{${mv(-64, 0, 230)}\\fad(70,0)}`;
    case 'slide-up': return `{${mv(0, 42, 230)}\\fad(70,0)}`;
    case 'soft-landing': return `{${mv(0, -52, 330)}\\fad(90,0)}`;
    case 'baby-steps': return `{${mv(0, 18, 200)}\\fad(80,0)}`;
    case 'blur-in': case 'blur-switch': return '{\\blur13\\alpha&H80&\\t(0,260,0.5,\\blur0\\alpha&H00&)}';
    case 'focus': return '{\\blur8\\alpha&H50&\\t(0,210,0.5,\\blur0\\alpha&H00&)}';
    case 'breathe': return '{\\fscx96\\fscy96\\t(0,650,1.6,\\fscx104\\fscy104)\\t(650,1300,1.6,\\fscx98\\fscy98)}';
    case 'baby-earthquake': return `{\\frz${seed % 2 ? 1.2 : -1.2}\\t(0,90,0.8,\\frz${seed % 2 ? -1 : 1})\\t(90,190,0.6,\\frz0)}`;
    case 'glitch-zoom': return '{\\fscx128\\fscy92\\t(0,100,0.5,\\fscx100\\fscy100)}';
    case 'underline': case 'box': case 'highlighter-box': case 'backdrop':
      return '{\\fad(60,0)}';
    case 'letter-rise': case 'rise': return `{${mv(0, 28, 250)}\\fad(80,0)}`;
    case 'letter-drop': case 'bounce-down': return `{${mv(0, -36, 210)}\\fad(60,0)}`;
    case 'letter-spring': case 'bouncy-reveal': case 'elastic': return '{\\fscx72\\fscy72\\t(0,145,0.5,\\fscx108\\fscy108)\\t(145,300,0.7,\\fscx100\\fscy100)\\fad(50,0)}';
    case 'letter-flip': return '{\\fscx18\\t(0,230,0.5,\\fscx100)\\fad(70,0)}';
    case 'letter-glide': case 'drift': case 'sweep': return `{${mv(-36, 0, 270)}\\fad(90,0)}`;
    case 'bounce-left': return `{${mv(-46, 0, 210)}\\fad(60,0)}`;
    case 'bounce-right': return `{${mv(46, 0, 210)}\\fad(60,0)}`;
    case 'settle': case 'focus-settle': return '{\\blur6\\fscx105\\fscy105\\t(0,270,0.5,\\blur0\\fscx100\\fscy100)\\fad(80,0)}';
    case 'launch': case 'letter-rush': return '{\\fscx60\\fscy60\\t(0,115,0.5,\\fscx112\\fscy112)\\t(115,240,0.7,\\fscx100\\fscy100)}';
    case 'blur-fade': case 'blur-reveal': case 'blur-unfold': case 'blur-lift': case 'fade':
      return '{\\blur12\\alpha&H90&\\t(0,310,0.5,\\blur0\\alpha&H00&)}';
    case 'bouncy-drop': return `{${mv(0, -64, 260)}\\fad(40,0)\\fscy86\\t(200,320,0.6,\\fscy104)\\t(320,430,0.7,\\fscy100)}`;
    case 'word-by-word': return '{\\fad(70,0)\\fscx92\\fscy92\\t(0,190,0.5,\\fscx100\\fscy100)}';
    case 'wheel': return '{\\frz-14\\fscx80\\fscy80\\alpha&H60&\\t(0,300,0.45,\\frz0\\fscx100\\fscy100\\alpha&H00&)}';
    case 'slide-down': return `{${mv(0, -48, 260)}\\fad(70,0)}`;
    case 'bounce-left-in': return `{${mv(-72, 0, 300)}\\fad(50,0)\\fscx94\\t(240,360,0.6,\\fscx103)\\t(360,460,0.7,\\fscx100)}`;
    case 'bounce-right-in': return `{${mv(72, 0, 300)}\\fad(50,0)\\fscx94\\t(240,360,0.6,\\fscx103)\\t(360,460,0.7,\\fscx100)}`;
    case 'reveal': return '{\\clip(0,0,9999,0)\\t(0,300,0.5,\\clip(0,0,9999,9999))\\fad(60,0)}';
    case 'fade-down': return `{${mv(0, -30, 300)}\\fad(160,0)}`;
    case 'blur': case 'blur-word': return '{\\blur16\\alpha&H70&\\fscx94\\fscy94\\t(0,300,0.5,\\blur0\\alpha&H00&\\fscx100\\fscy100)}';
    case 'hop': return `{\\move(${Math.round(cx)},${Math.round(cy + 22)},${Math.round(cx)},${Math.round(cy - 10)},0,170)\\fad(40,0)\\fscy90\\t(170,300,0.6,\\fscy100)}`;
    case 'slide-right': return `{${mv(-56, 0, 260)}\\fad(70,0)}`;
    case 'slide-upward': return `{${mv(0, 48, 260)}\\fad(70,0)}`;
    case 'random': return seed % 3 === 0
      ? '{\\frz-6\\fscx76\\fscy76\\t(0,260,0.45,\\frz0\\fscx104\\fscy104)\\t(260,380,0.7,\\fscx100\\fscy100)}'
      : seed % 3 === 1
        ? `{${mv(-58, -24, 270)}\\fad(50,0)}`
        : '{\\blur10\\fscx122\\fscy88\\t(0,260,0.5,\\blur0\\fscx100\\fscy100)}';
    case 'flicker': return '{\\alpha&H60&\\t(0,70,0.7,\\alpha&H00&)\\t(70,130,0.7,\\alpha&H38&)\\t(130,220,0.6,\\alpha&H00&)}';
    case 'wave': return `{\\move(${Math.round(cx)},${Math.round(cy + 14)},${Math.round(cx)},${Math.round(cy - 4)},0,200)\\fad(70,0)}`;
    case 'typewriter-wipe': return '{\\clip(0,0,0,9999)\\t(0,290,0.6,\\clip(0,0,9999,9999))\\fad(40,0)}';
    default: return '{\\fad(80,0)}';
  }
}

// Active (spoken) word: colour + scale transition IN at the word's start
// time instead of instantly jumping to highlighted/bigger, overshoot a
// touch, settle, and — if the next word is far away — relax back before
// the step ends so the highlight never sticks during silence.
function activeTag({ col, primary, sc, stepMs, wordMs, wipe }) {
  if (wipe) {
    // Karaoke wipe: \kf sweeps SecondaryColour -> PrimaryColour across the
    // word, so set primary=highlight, secondary=normal text. (Before, the
    // word was set straight to the highlight colour, killing the wipe.)
    const kf = Math.max(1, Math.round(Math.min(stepMs, Math.max(wordMs, 120)) / 10));
    return `\\1c${col}&\\2c${primary}&\\kf${kf}`;
  }
  const settle = Math.max(100, sc - Math.round((sc - 100) * 0.35));
  const inMs = Math.max(50, Math.min(110, Math.round(stepMs * 0.35)));
  let tag = `\\1c${primary}&\\fscx100\\fscy100\\t(0,${inMs},0.5,\\1c${col}&\\fscx${sc}\\fscy${sc})` +
    `\\t(${inMs},${inMs + 110},0.7,\\fscx${settle}\\fscy${settle})`;
  if (stepMs > wordMs + 260 && stepMs > 480) {
    const relaxAt = Math.max(inMs + 130, Math.round(wordMs + 90));
    tag += `\\t(${relaxAt},${relaxAt + 130},0.6,\\1c${primary}&\\fscx100\\fscy100)`;
  }
  return tag;
}

const SHUFFLE_FONTS = ['Instrument Serif', 'Anton', 'Dancing Script', 'Space Grotesk', 'Playfair Display', 'Fredoka'];
const SCRAMBLE = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789@#$%';
const scramble = (word, seed) => word.split('').map((c, i) =>
  (/[a-z0-9]/i.test(c) ? SCRAMBLE[(seed * 7 + i * 13) % SCRAMBLE.length] : c)).join('');

// style: { textColor, highlightColor, font, captionSize, captionOpacity,
//   aspectRatio, captionStyle, customize:{font,weight,textColor,case,animation},
//   autoHook:{ enabled, type:'viral'|'headline', text, showHookOnly } }
function buildAssFile(destPath, whisperData, start, end, style = {}) {
  const words = Array.isArray(whisperData?.words) ? whisperData.words : [];
  const segments = Array.isArray(whisperData?.segments) ? whisperData.segments : [];
  const tpl = applyCustomize(resolveCaptionStyle(style.captionStyle), {
    ...(style.customize || {}),
    font: style.customize?.font || style.font,
    textColor: style.customize?.textColor || style.textColor,
    animation: style.customize?.animation || style.animation,
    case: style.customize?.case || style.captionCase,
    weight: style.customize?.weight ?? style.fontWeight,
    italic: style.customize?.italic ?? style.captionItalic,
    underline: style.customize?.underline ?? style.captionUnderline,
  });
  const clipDur = Math.max(0, end - start);

  let events = [];
  if (words.length > 0) {
    const inRange = words.filter((w) => (w.end ?? 0) > start && (w.start ?? 0) < end);
    const maxLines = Math.max(1, Math.min(3, Math.round(Number(style.captionLines) || 1)));
    const perLine = tpl ? tpl.per : 4;
    const lines = groupWords(inRange, perLine * maxLines, (tpl && tpl.per > 4 ? 42 : 18) * maxLines);
    events = lines.map((line) => ({
      start: Math.max(0, line[0].start - start),
      end: Math.min(clipDur, line[line.length - 1].end - start),
      text: line.map((l) => l.word).join(' '),
      words: line.map((l) => ({
        word: l.word,
        start: Math.max(0, l.start - start),
        end: Math.min(clipDur, l.end - start),
      })),
    }));
  } else if (segments.length > 0) {
    events = segments
      .filter((s) => (s.end ?? 0) > start && (s.start ?? 0) < end)
      .map((s) => ({ start: Math.max(0, s.start - start), end: Math.min(clipDur, s.end - start), text: (s.text || '').trim() }));
  }
  events = events.filter((e) => e.text && e.end > e.start && e.end - e.start >= 0.08);

  const hook = style.autoHook && style.autoHook.enabled && style.autoHook.text
    ? style.autoHook : null;
  if (events.length === 0 && !hook) return null;
  if (hook && hook.showHookOnly) events = [];

  const ratio = style.aspectRatio || '9:16';
  const { w: playW, h: playH } = getAspectDimensions(ratio);
  const scale = playH / 1280;
  const captionSize = clampNum(style.captionSize, 10, 40, 20); // 20 = small/medium size
  const captionOpacity = clampNum(style.captionOpacity, 0, 100, 100);
  const requestedFont = String(style.font || (tpl && tpl.font) || 'DejaVu Sans').replace(/[',]/g, ' ').trim() || 'DejaVu Sans';
  const baseFont = requestedFont === 'Inter ExtraBold' ? 'Inter' : requestedFont; // Inter variable font installed; ASS bold renders ExtraBold weight
  const textColor = style.textColor || (tpl && tpl.text) || '#ffffff';
  const highlightColor = style.highlightColor || (tpl && tpl.hi) || '#ffd600';
  const highlight2Color = style.highlight2Color || (tpl && tpl.hi2) || highlightColor;

  const primary = hexToAss(textColor, captionOpacity);
  const highlight = hexToAss(highlightColor, captionOpacity);
  const highlight2 = hexToAss(highlight2Color, captionOpacity);
  const boxed = tpl && (tpl.box || tpl.pill || tpl.backdrop || tpl.chip || tpl.bar);
  const outlineCol = tpl && tpl.box ? hexToAss(tpl.hi, 100)
    : tpl && tpl.chip ? hexToAss('#facc15', 100)
    : tpl && tpl.bar ? hexToAss('#ffffff', 100)
    : tpl && tpl.backdrop ? hexToAss('#000000', 78)
    : tpl && tpl.pill ? hexToAss('#000000', 62)
    : hexToAss((tpl && tpl.outline) || '#000000', captionOpacity);
  const backCol = tpl && tpl.glow ? hexToAss(tpl.hi, 55) : '&H7F000000';

  const fontSize = Math.max(6, Math.round(23 * (captionSize / 20) * scale * (tpl && tpl.scale ? tpl.scale : 1)));
  const outline = style.captionStroke != null && style.captionStroke !== ''
    ? Math.max(0, Math.round(fontSize * (clampNum(style.captionStroke, 0, 100, 0) / 100) * 0.30))
    : tpl && tpl.stroke ? Math.max(1, Math.round(fontSize * tpl.stroke * 0.35)) : Math.max(2, Math.round(5 * scale));
  const captionShadow = clampNum(style.captionShadow, 0, 100, 0);
  const shadow = (tpl && tpl.glow ? Math.round(6 * scale)
    : Math.max(0, Math.round(fontSize * ((tpl && tpl.shadow) || 0.04))))
    + Math.round((captionShadow / 100) * 5 * scale);
  const marginH = Math.round(60 * (playW / 720));
  const marginV = Math.round(300 * scale);
  const hookSize = Math.round(fontSize * 0.92);
  const hookMarginV = Math.round(110 * scale);

  const styleLine = (name, size, align, mv, borderStyle) =>
    `Style: ${name},${baseFont},${size},${primary},${highlight},${outlineCol},${backCol},` +
    `${requestedFont === 'Inter ExtraBold' ? -1 : tpl && tpl.bold === false ? 0 : -1},${tpl && tpl.italic ? -1 : 0},${tpl && tpl.underline ? -1 : 0},` +
    `${tpl && tpl.strike ? -1 : 0},100,100,${tpl && tpl.spacing ? Math.round(size * tpl.spacing) : 2},0,` +
    `${borderStyle},${outline},${shadow},${align},${marginH},${marginH},${mv},1`;

  const header = `[Script Info]
Title: Snipply Captions
ScriptType: v4.00+
PlayResX: ${playW}
PlayResY: ${playH}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
${styleLine('Snipply', fontSize, 2, marginV, boxed ? 3 : 1)}
${styleLine('SnipplyHook', hookSize, 8, hookMarginV, 3)}

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const caseWord = (w) => (tpl && tpl.upper ? w.toUpperCase() : tpl && tpl.lower ? w.toLowerCase() : w);
  const dialogues = [];

  // ── Auto hook: viral = top first 3s, headline = top whole clip ──
  if (hook) {
    const hookEnd = hook.type === 'headline' ? clipDur : Math.min(3, clipDur);
    const hookText = esc(String(hook.text).slice(0, 90)).toUpperCase();
    dialogues.push(
      `Dialogue: 2,${fmt(0)},${fmt(hookEnd)},SnipplyHook,,0,0,0,,` +
      `{\\fad(150,200)\\fscx85\\fscy85\\t(0,220,\\fscx100\\fscy100)\\1c${hexToAss('#ffffff')}&\\3c${hexToAss('#000000', 80)}&}${hookText}`
    );
  }

  const isKeyword = (w) => w.length >= 5 || /^\$?\d/.test(w);
  // Caption centre in PlayRes coordinates (user position, else default
  // bottom-centre above marginV). Entry \move tags animate around this.
  const posIn = style.captionPosition;
  const hasPos = posIn && Number.isFinite(posIn.x) && Number.isFinite(posIn.y);
  const clamp01 = (n) => Math.min(0.95, Math.max(0.05, n));
  const capX = hasPos ? Math.round(clamp01(posIn.x) * playW) : Math.round(playW / 2);
  const capY = hasPos ? Math.round(clamp01(posIn.y) * playH)
    : Math.round(playH - marginV - fontSize * 0.55);

  for (const e of events) {
    if (!tpl || !Array.isArray(e.words) || !e.words.length) {
      dialogues.push(`Dialogue: 0,${fmt(e.start)},${fmt(e.end)},Snipply,,0,0,0,,{\\fad(90,90)}${esc(e.text)}`);
      continue;
    }
    e.words.forEach((w, i) => {
      const stepStart = i === 0 ? e.start : Math.max(e.start, w.start);
      const stepEnd = i + 1 < e.words.length ? Math.max(stepStart + 0.05, e.words[i + 1].start) : e.end;
      if (stepEnd <= stepStart) return;

      // Typewriter: reveal characters across the whole line duration.
      if (tpl.effect === 'typewriter') {
        const full = e.words.map((x) => caseWord(x.word)).join(' ');
        const total = Math.max(0.1, e.end - e.start);
        const shown = Math.max(1, Math.round(full.length * ((stepEnd - e.start) / total)));
        dialogues.push(`Dialogue: 0,${fmt(stepStart)},${fmt(stepEnd)},Snipply,,0,0,0,,${esc(full.slice(0, shown))}▌`);
        return;
      }
      // Decode: scramble active word, resolve in last third of its step.
      if (tpl.effect === 'decode' && stepEnd - stepStart > 0.18) {
        const mid = stepStart + (stepEnd - stepStart) * 0.55;
        const pre = e.words.map((x, j) => esc(caseWord(j === i ? scramble(x.word, i + 1) : x.word))).join(' ');
        dialogues.push(`Dialogue: 0,${fmt(stepStart)},${fmt(mid)},Snipply,,0,0,0,,{\\1c${highlight}&}${pre}`);
        const post = e.words.map((x) => esc(caseWord(x.word))).join(' ');
        dialogues.push(`Dialogue: 0,${fmt(mid)},${fmt(stepEnd)},Snipply,,0,0,0,,${post}`);
        return;
      }

      const parts = e.words.map((x, j) => {
        let word = esc(caseWord(x.word));
        if (tpl.effect === 'shuffle') {
          word = `{\\fn${SHUFFLE_FONTS[(j + i) % SHUFFLE_FONTS.length]}}${word}{\\fn${baseFont}}`;
        }
        if (tpl.reveal && j > i) return `{\\alpha&HFF&}${word}{\\alpha&H00&}`;
        if (tpl.effect === 'keyword' && isKeyword(x.word)) {
          const ks = tpl.keywordScale ? Math.round(100 * (1 + tpl.keywordScale)) : 100;
          const ka = tpl.keywordScale ? Math.round(100 * (1 + tpl.keywordScale + 0.10)) : 100;
          const accent = tpl.accentFont ? `\\fn${tpl.accentFont}${tpl.accentItalic ? '\\i1' : ''}` : '';
          const reset = `{\\1c${primary}&\\fscx100\\fscy100\\fn${baseFont}\\i0}`;
          return j === i
            ? `{${accent}${activeTag({ col: highlight, primary, sc: ka, stepMs: (stepEnd - stepStart) * 1000, wordMs: (w.end - w.start) * 1000 })}}${word}${reset}`
            : `{${accent}\\1c${highlight}&\\fscx${ks}\\fscy${ks}}${word}${reset}`;
        }
        if (j === i) {
          const col = tpl.box || tpl.chip ? hexToAss(tpl.boxText || '#000000', captionOpacity) : highlight;
          const sc = tpl.activeScale ? Math.round(100 * (1 + tpl.activeScale))
            : tpl.entry === 'grow' ? 132 : 112;
          const stepMs = (stepEnd - stepStart) * 1000;
          const wordMs = Math.max(60, (w.end - w.start) * 1000);
          if (tpl.effect === 'elastic') {
            return `{\\1c${primary}&\\fscx130\\fscy75\\t(0,150,0.5,\\1c${col}&\\fscx96\\fscy108)\\t(150,290,0.7,\\fscx104\\fscy104)}${word}{\\1c${primary}&\\fscx100\\fscy100}`;
          }
          if (tpl.entry === 'grow') {
            const growMs = Math.max(140, Math.min(420, Math.round(stepMs * 0.75)));
            return `{\\1c${primary}&\\fscx100\\fscy100\\t(0,${growMs},0.45,\\1c${col}&\\fscx${sc}\\fscy${sc})}${word}{\\1c${primary}&\\fscx100\\fscy100}`;
          }
          return `{${activeTag({ col, primary, sc, stepMs, wordMs, wipe: !!tpl.wipe })}}${word}{\\1c${primary}&\\fscx100\\fscy100}`;
        }
        if (tpl.effect === 'gradient') {
          const cols = ['#ec4899', '#f472b6', '#fb923c', '#facc15', '#ffffff'];
          return `{\\1c${hexToAss(cols[j % cols.length], captionOpacity)}&}${word}{\\1c${primary}&}`;
        }
        if (/^\$?\d/.test(x.word)) return `{\\1c${highlight2}&}${word}{\\1c${primary}&}`;
        if (tpl.effect === 'focus' && j !== i) return `{\\blur6\\alpha&H60&}${word}{\\blur0\\alpha&H00&}`;
        if (tpl.effect === 'negative' && j > i) return `{\\alpha&HC0&}${word}{\\alpha&H00&}`;
        if (tpl.dim && j > i) return `{\\alpha&H8C&}${word}{\\alpha&H00&}`;
        if (tpl.wipe && j < i) return `{\\1c${highlight}&}${word}{\\1c${primary}&}`;
        return word;
      });

      const maxLines2 = Math.max(1, Math.min(3, Math.round(Number(style.captionLines) || 1)));
      let text;
      if (tpl.effect === 'keyword' && tpl.stack) {
        const ki = e.words.findIndex((x) => isKeyword(x.word));
        if (ki >= 0) {
          const before = parts.slice(0, ki).join(' ');
          const after = parts.slice(ki + 1).join(' ');
          text = [before, parts[ki], after].filter(Boolean).join('\\N');
        } else text = parts.join(' ');
      }
      else if (tpl.effect === 'stack') text = parts.join('\\N');
      else if (maxLines2 > 1) {
        const per = Math.max(1, tpl.per || 3); const rows = [];
        for (let k = 0; k < parts.length; k += per) rows.push(parts.slice(k, k + per).join(' '));
        text = rows.slice(0, maxLines2).join('\\N');
      } else text = parts.join(' ');
      const entry = entryTag(tpl.entry || 'pop', i === 0, dialogues.length, capX, capY);
      const tilt = tpl.tilt ? `{\\frz${(dialogues.length % 3) - 1}}` : '';

      if (tpl.effect === 'glitch') {
        // RGB-split copies under the main text (approximation of glitch).
        dialogues.push(`Dialogue: 0,${fmt(stepStart)},${fmt(stepEnd)},Snipply,,0,0,0,,{\\an5\\pos(${capX - 4},${capY})\\1c${hexToAss('#ff003c')}&\\alpha&H40&}${esc(e.words.map((x) => caseWord(x.word)).join(' '))}`);
        dialogues.push(`Dialogue: 0,${fmt(stepStart)},${fmt(stepEnd)},Snipply,,0,0,0,,{\\an5\\pos(${capX + 4},${capY})\\1c${hexToAss('#00e5ff')}&\\alpha&H40&}${esc(e.words.map((x) => caseWord(x.word)).join(' '))}`);
      }
      if (tpl.effect === 'retro3d') {
        dialogues.push(`Dialogue: 0,${fmt(stepStart)},${fmt(stepEnd)},Snipply,,0,0,0,,{\\an5\\pos(${capX + 5},${capY + 5})\\1c${highlight2}&}${esc(e.words.map((x) => caseWord(x.word)).join(' '))}`);
      }
      dialogues.push(`Dialogue: 1,${fmt(stepStart)},${fmt(stepEnd)},Snipply,,0,0,0,,${entry.includes('\\move(') ? '{\\an5}' : ''}${entry}${tilt}${text}`);
      if (tpl.effect === 'dot') {
        dialogues.push(`Dialogue: 2,${fmt(stepStart)},${fmt(stepEnd)},Snipply,,0,0,0,,{\\an5\\1c${highlight}&\\fscx70\\fscy70\\move(${capX},${Math.round(capY - fontSize * 1.15)},${capX},${Math.round(capY - fontSize * 0.92)},0,190)}●`);
      }
    });
  }

  // Place caption lines (not the top auto-hook) at the caption centre.
  // Lines whose entry animation uses \move already carry their position;
  // \pos would conflict with \move, so only add it to the others.
  const placement = `{\\an5\\pos(${capX},${capY})}`;
  const body = dialogues.map((line) => (line.includes(',Snipply,') && !line.includes('\\move(')
    ? line.replace(/^((?:[^,]*,){9})/, (_, prefix) => prefix + placement) : line)).join('\n');
  fs.writeFileSync(destPath, header + body + '\n', 'utf8');
  return destPath;
}

async function burnCaptions(inputPath, assPath, outputPath) {
  // Logged so production runs show the exact render command used per clip.
  const cmd = `ffmpeg -i "${inputPath}" -vf "ass=${assPath}" -c:v libx264 -preset veryfast -crf 23 -c:a copy -movflags +faststart "${outputPath}" -y`;
  console.log(`[captions] ffmpeg: ${cmd}`);
  await execAsync(cmd, { timeout: 10 * 60 * 1000 });
  return outputPath;
}

module.exports = { buildAssFile, burnCaptions, groupWords, hexToAss, CAPTION_FONTS };
