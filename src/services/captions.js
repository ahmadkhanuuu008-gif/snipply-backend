// ASS caption generation + burning via ffmpeg/libass.
// Supports 100+ caption styles, the 56 watched animations, customize,
// auto hook (viral hook first 3s / headline whole video).
const { exec } = require('child_process');
const { promisify } = require('util');
const execAsync = promisify(exec);
const fs = require('fs');
const { getAspectDimensions } = require('./ffmpeg');
const { resolveCaptionStyle, resolveAutoEditCaptionStyle, applyCustomize, CAPTION_FONTS } = require('./captionStyles');
const { parseFont, firstColor } = require('./captionBanger');

// Segment -> word fallback: some Whisper responses carry segments with text
// but no word timestamps. Spread each segment's words evenly across its
// span so captions still render with sane timing instead of vanishing.
function wordsFromSegments(segments) {
  const words = [];
  for (const seg of segments || []) {
    const text = String(seg?.text || '').trim();
    const start = Number(seg?.start); const end = Number(seg?.end);
    if (!text || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const parts = text.split(/\s+/).filter(Boolean);
    const step = (end - start) / parts.length;
    parts.forEach((word, i) => words.push({
      word, start: start + i * step, end: start + (i + 1) * step,
    }));
  }
  return words;
}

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

// Real Shamani semantic keyword colours: bad/negative = red,
// good/positive = green, clue/insight = blue, everything else white.
// Deterministic word lists (exact + stem prefixes); bad wins over clue
// wins over good. Colour only — never size: a red word stays inline at
// the same size as every other word, never a big middle hero.
const SEMANTIC_BAD = new Set(('bad fail fails failed failing failure failures lose loses losing lost loss losses wrong mistake mistakes problem problems pain painful fear fears afraid scared danger dangerous kill kills killed killing death dead die dies hate hates stupid dumb waste wasted regret regrets struggle struggles suffering suffer stress stressed anxiety anxious depressed depression sick illness enemy enemies war destroy destroys destroyed ruin ruined trap traps scam scams lie lies lying liar cheat cheats cheating steal steals crime prison bankrupt bankruptcy crash crashed crisis disaster disasters trouble troubles terrible horrible awful worst negative never stop broke poor weak weakness lazy quit quits debt debts').split(' '));
const SEMANTIC_GOOD = new Set(('good great best success successful succeed succeeds win wins winning winner winners money rich wealth wealthy profit profits growth grow grows growing freedom free strong strength happy happiness love loves health healthy opportunity opportunities achieve achieves achievement goal goals power powerful confident confidence smart genius amazing excellent perfect beautiful advantage advantages benefit benefits improve improves improved improvement progress rise rises rising million millions billion billions fortune lucky blessed peace energy positive').split(' '));
const SEMANTIC_CLUE = new Set(('clue clues secret secrets key keys trick tricks lesson lessons learn learns learning idea ideas strategy strategies system systems habit habits truth reason reasons why how focus focused discipline disciplined rule rules step steps method methods plan plans think thinks thinking mindset knowledge wisdom advice tip tips hack hacks formula principles principle discover discovers understanding understand understands realize realizes remember important notice watch listen question questions answer answers solution solutions').split(' '));
function semanticWordColor(word, semantic) {
  if (!semantic) return null;
  const w = String(word || '').toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return null;
  if (SEMANTIC_BAD.has(w)) return semantic.bad;
  if (SEMANTIC_CLUE.has(w)) return semantic.clue;
  if (SEMANTIC_GOOD.has(w)) return semantic.good;
  return null;
}

// Entry animation tag — the 56 animations watched in Samsaam's editor
// 2026-12-30, recreated clean-room from the visible motion (panel order in
// captionStyles.js). Each one moves differently: direction, distance,
// scale, fade/blur, rotation and easing follow the watched spec, not one
// generic motion renamed. ASS/libass limits, honestly: no true spring
// physics (eased overshoot keyframes approximate it), blur is libass
// gaussian blur, and a single word/letter cannot be \move-d inside a line
// (per-letter entrances use staggered scale/alpha/rotation per letter).
//  * \move() takes ABSOLUTE PlayRes coordinates around the caption centre.
//  * \t(t1,t2,accel,tags): accel < 1 = ease-out, > 1 = ease-in.
//  * Line entry runs ONCE on the first word step; later steps animate the
//    spoken word itself (activeAnimExtra / letterSplit below), exactly one
//    highlighted word at a time with a smooth handover.
const LETTER_ANIMS = new Set(['letters-rise-up', 'letters-drop-in', 'letters-spring',
  'letters-flip-up', 'letters-glide-in', 'letters-rise-strong', 'letter-rush',
  'letter-rush-pop', 'letter-glide', 'letter-rise', 'slide-left-by-character',
  'wave', 'construct-pop', 'typewriter-wipe']);

function entryTag(anim, isFirst, seed = 0, cx = 360, cy = 900) {
  if (!isFirst) return '';
  const mv = (dx, dy, ms) => `\\move(${Math.round(cx + dx)},${Math.round(cy + dy)},${Math.round(cx)},${Math.round(cy)},0,${ms})`;
  const pop = (from, over, ms) => `{\\fscx${from}\\fscy${from}\\alpha&H70&\\t(0,${ms},0.5,\\fscx${over}\\fscy${over}\\alpha&H00&)\\t(${ms},${ms + 100},0.7,\\fscx100\\fscy100)}`;
  const blur = (b, ms, extra = '') => `{\\blur${b}\\alpha&H80&${extra}\\t(0,${ms},0.5,\\blur0\\alpha&H00&)}`;
  switch (anim) {
    // ── Letter animations (line-level part; letters stagger per word) ──
    case 'letters-rise-up': return `{${mv(0, 30, 240)}\\fad(60,0)}`;
    case 'letters-drop-in': return `{${mv(0, -38, 220)}\\fad(60,0)}`;
    case 'letters-spring': return `{${mv(0, 34, 200)}\\fscy82\\t(200,330,0.55,\\fscy108)\\t(330,430,0.7,\\fscy100)\\fad(50,0)}`;
    case 'letters-flip-up': return '{\\frx72\\alpha&H60&\\t(0,260,0.5,\\frx0\\alpha&H00&)}';
    case 'letters-glide-in': return `{${mv(58, 0, 300)}\\fad(80,0)}`;
    case 'letters-rise-strong': return `{${mv(0, 58, 280)}\\fad(60,0)}`;
    // ── Main list ──
    case 'none': return '';
    case 'appear': return '{\\fad(45,0)}'; // quicker/subtler than Fade In
    case 'word-by-word': return '{\\fad(70,0)\\fscx94\\fscy94\\t(0,170,0.5,\\fscx100\\fscy100)}';
    case 'pop': return pop(52, 112, 120); // fastest scale entrance, snap overshoot
    case 'settle-up': return `{${mv(0, 20, 300)}\\fad(90,0)}`; // short rise, soft settle, no bounce
    case 'bouncy-reveal': return '{\\fscx64\\fscy64\\alpha&H60&\\t(0,190,0.5,\\fscx108\\fscy108\\alpha&H00&)\\t(190,330,0.65,\\fscx96\\fscy96)\\t(330,450,0.7,\\fscx100\\fscy100)}'; // softer/longer than Pop (bounce strength 50)
    case 'bounce-left': return `{${mv(-64, 0, 250)}\\fscx92\\t(220,340,0.6,\\fscx104)\\t(340,440,0.7,\\fscx100)\\fad(50,0)}`;
    case 'bounce-right': return `{${mv(64, 0, 210)}\\fscx92\\t(190,300,0.6,\\fscx104)\\t(300,390,0.7,\\fscx100)\\fad(50,0)}`; // faster than from-left
    case 'bounce-down': return `{${mv(0, -56, 230)}\\fscy84\\t(210,330,0.6,\\fscy106)\\t(330,430,0.7,\\fscy100)\\fad(45,0)}`;
    case 'bounce': return '{\\fscy58\\t(0,150,0.55,\\fscy116)\\t(150,240,0.7,\\fscy94)\\t(240,340,0.65,\\fscy100)}';
    case 'rise': return `{${mv(0, 44, 320)}\\fad(90,0)}`; // smooth, no bounce
    case 'slide-up': return `{${mv(0, 34, 200)}\\fad(60,0)}`; // quick short slide
    case 'slide-down': return `{${mv(0, -44, 240)}\\fad(70,0)}`;
    case 'slide-in-right': return `{${mv(72, 0, 260)}\\fad(70,0)}`;
    case 'slide-up-words': return `{${mv(0, 40, 260)}\\fad(70,0)}`;
    case 'settle-down': return `{${mv(0, -20, 300)}\\fad(90,0)}`; // mirror of Settle Up
    case 'drift-glide': return `{${mv(-42, 22, 420)}\\fad(130,0)}`; // slow floaty diagonal
    case 'sweep-rise': return `{${mv(0, 26, 150)}\\fad(40,0)}`; // fast swift sweep
    case 'launch-up': return `{${mv(0, 78, 190)}\\fscx88\\fscy88\\t(0,190,0.45,\\fscx104\\fscy104)\\t(190,300,0.7,\\fscx100\\fscy100)\\fad(40,0)}`; // farther burst than Sweep
    case 'scale-up': return '{\\fscx58\\fscy58\\alpha&H50&\\t(0,280,0.45,\\fscx100\\fscy100\\alpha&H00&)}'; // grow, no bounce
    case 'scale-down': return '{\\fscx146\\fscy146\\alpha&H40&\\t(0,280,0.45,\\fscx100\\fscy100\\alpha&H00&)}'; // shrink to final
    case 'construct-pop': return '{\\frz-4\\fscx46\\fscy46\\alpha&H60&\\t(0,140,0.5,\\frz1\\fscx110\\fscy110\\alpha&H00&)\\t(140,260,0.7,\\frz0\\fscx100\\fscy100)}';
    case 'blur-fade': return blur(7, 300);
    case 'blur-in': return blur(12, 270);
    case 'blur-reveal-words': return blur(9, 280);
    case 'blur-reveal-random': return blur(9, 300); // out-of-order reveal is per word (see parts)
    case 'blur-unfold': return '{\\blur10\\fscx52\\alpha&H70&\\t(0,320,0.5,\\blur0\\fscx100\\alpha&H00&)}'; // expanding reveal
    case 'blur-lift': return `{${mv(0, 36, 300)}\\blur10\\alpha&H70&\\t(0,300,0.5,\\blur0\\alpha&H00&)}`;
    // Phrase-swap pop + motion-blur swing: whole phrase swings in from
    // the left blurred and stretched, overshoots, settles sharp.
    case 'motion-blur-swing': return `{${mv(-54, 14, 320)}\\frz-6\\blur9\\fscx118\\fscy92\\alpha&H70&\\t(0,200,0.5,\\frz2.5\\blur3\\fscx104\\fscy104\\alpha&H00&)\\t(200,340,0.65,\\frz0\\blur0\\fscx100\\fscy100)}`;
    case 'focus-settle': return '{\\blur5\\fscx107\\fscy107\\alpha&H40&\\t(0,300,0.5,\\blur0\\fscx100\\fscy100\\alpha&H00&)}'; // camera-focus settle
    case 'word-rise-blur': return `{${mv(0, 46, 290)}\\blur11\\alpha&H70&\\t(0,290,0.5,\\blur0\\alpha&H00&)}`;
    case 'letter-rush': return `{${mv(-66, 0, 200)}\\fad(40,0)}`;
    case 'letter-rush-pop': return `{${mv(-52, 0, 180)}\\fscx78\\fscy78\\t(0,180,0.5,\\fscx106\\fscy106)\\t(180,290,0.7,\\fscx100\\fscy100)\\fad(40,0)}`;
    case 'letter-glide': return `{${mv(-44, 0, 340)}\\fad(100,0)}`; // gentler than Rush
    case 'letter-rise': return `{${mv(0, 32, 270)}\\fad(70,0)}`;
    case 'flicker-in': return '{\\alpha&HFF&\\t(0,45,0.7,\\alpha&H00&)\\t(45,90,0.7,\\alpha&HC0&)\\t(90,140,0.7,\\alpha&H00&)\\t(140,185,0.7,\\alpha&H70&)\\t(185,260,0.6,\\alpha&H00&)}';
    // ── New animations ──
    case 'fade-in': return '{\\fad(240,0)}'; // clean slow fade, slower than Appear
    case 'drop-in': return `{${mv(0, -62, 240)}\\fscy90\\t(220,320,0.6,\\fscy103)\\t(320,410,0.7,\\fscy100)\\fad(40,0)}`;
    case 'slide-up-new': return `{${mv(0, 46, 270)}\\fad(90,0)}`; // same family as Slide Up, a touch longer/softer
    case 'fade-and-scale': return '{\\fscx80\\fscy80\\alpha&HFF&\\t(0,300,0.5,\\fscx100\\fscy100\\alpha&H00&)}';
    case 'bounce-in': return `{${mv(0, -34, 210)}\\fscx70\\fscy70\\t(0,210,0.5,\\fscx110\\fscy110)\\t(210,320,0.65,\\fscx96\\fscy96)\\t(320,430,0.7,\\fscx100\\fscy100)\\fad(40,0)}`;
    case 'elastic': return '{\\fscx58\\fscy118\\t(0,150,0.5,\\fscx122\\fscy84)\\t(150,260,0.65,\\fscx92\\fscy106)\\t(260,380,0.65,\\fscx104\\fscy98)\\t(380,480,0.7,\\fscx100\\fscy100)}';
    case 'highlight': return '{\\fad(60,0)}'; // emphasis lives on the spoken word
    case 'blur-and-sharpen': return '{\\blur16\\fscx106\\fscy106\\alpha&H60&\\t(0,340,0.5,\\blur0\\fscx100\\fscy100\\alpha&H00&)}'; // strong focus pull
    case 'wave': return `{${mv(0, 16, 240)}\\fad(70,0)}`; // per-letter wave on the spoken word
    case 'slide-in-from-left': return `{${mv(-78, 0, 270)}\\fad(70,0)}`;
    case 'color-transition': return '{\\fad(80,0)}'; // colour shift lives on the spoken word
    case 'pulsing-dot': return '{\\fad(60,0)}'; // continuous pulse on the spoken word
    case 'typewriter-wipe': return '{\\clip(0,0,0,9999)\\t(0,320,0.6,\\clip(0,0,9999,9999))\\fad(40,0)}';
    case 'slide-left-by-character': return `{${mv(52, 0, 280)}\\fad(70,0)}`;
    case 'slide-up-by-word': return `{${mv(0, 38, 290)}\\fad(80,0)}`;
    default: return pop(60, 108, 130); // removed/unknown animation -> Pop
  }
}

// Spoken-word extra motion for non-letter animations (blur/flicker/glow
// ride alongside the colour+scale handover in activeTag).
function activeAnimExtra(anim) {
  switch (anim) {
    case 'blur-fade': return '\\blur6\\t(0,220,0.5,\\blur0)';
    case 'blur-in': case 'blur-reveal-words': case 'blur-reveal-random':
      return '\\blur9\\t(0,230,0.5,\\blur0)';
    case 'blur-unfold': return '\\blur8\\t(0,240,0.5,\\blur0)';
    case 'blur-lift': case 'word-rise-blur': return '\\blur10\\t(0,240,0.5,\\blur0)';
    case 'motion-blur-swing': return '\\blur8\\frz-5\\t(0,150,0.5,\\blur2\\frz2)\\t(150,260,0.65,\\blur0\\frz0)';
    case 'focus-settle': return '\\blur4\\t(0,240,0.5,\\blur0)';
    case 'blur-and-sharpen': return '\\blur14\\t(0,280,0.5,\\blur0)';
    case 'flicker-in': return '\\alpha&HC0&\\t(0,40,0.7,\\alpha&H00&)\\t(40,85,0.7,\\alpha&H80&)\\t(85,150,0.6,\\alpha&H00&)';
    case 'appear': return '\\alpha&H90&\\t(0,60,0.6,\\alpha&H00&)';
    case 'fade-in': return '\\alpha&HFF&\\t(0,200,0.55,\\alpha&H00&)';
    case 'fade-and-scale': return '\\alpha&H80&\\t(0,220,0.5,\\alpha&H00&)';
    default: return '';
  }
}

// Per-letter entrance for the spoken word: letters stagger left-to-right
// with the animation's own motion (scale/alpha/rotation — ASS cannot move
// one letter inside a line, so vertical/horizontal travel is approximated
// with the matching squash/stretch, reported honestly).
function letterSplit(word, anim, col, primary) {
  const chars = [...word];
  const stagger = { 'letter-rush': 22, 'letter-rush-pop': 26, 'construct-pop': 30,
    'letters-glide-in': 38, 'letter-glide': 48, 'typewriter-wipe': 48,
    'slide-left-by-character': 42, 'wave': 55 }[anim] || 36;
  return chars.map((ch, li) => {
    const d = li * stagger;
    let tag;
    switch (anim) {
      case 'letters-rise-up': tag = `\\alpha&HFF&\\fscy62\\t(${d},${d + 150},0.5,\\alpha&H00&\\fscy100)`; break;
      case 'letters-rise-strong': tag = `\\alpha&HFF&\\fscy38\\t(${d},${d + 200},0.5,\\alpha&H00&\\fscy100)`; break;
      case 'letters-drop-in': tag = `\\alpha&HFF&\\fscy138\\t(${d},${d + 170},0.55,\\alpha&H00&\\fscy100)`; break;
      case 'letters-spring': tag = `\\alpha&HFF&\\fscx64\\fscy64\\frz${li % 2 ? 5 : -5}\\t(${d},${d + 150},0.5,\\alpha&H00&\\fscx114\\fscy114\\frz${li % 2 ? -2 : 2})\\t(${d + 150},${d + 280},0.65,\\fscx100\\fscy100\\frz0)`; break;
      case 'letters-flip-up': tag = `\\alpha&HFF&\\frx84\\t(${d},${d + 210},0.5,\\alpha&H00&\\frx0)`; break;
      case 'letters-glide-in': tag = `\\alpha&HFF&\\fscx34\\t(${d},${d + 220},0.5,\\alpha&H00&\\fscx100)`; break;
      case 'letter-rush': tag = `\\alpha&HFF&\\fscx26\\t(${d},${d + 130},0.5,\\alpha&H00&\\fscx100)`; break;
      case 'letter-rush-pop': tag = `\\alpha&HFF&\\fscx40\\fscy40\\t(${d},${d + 120},0.5,\\alpha&H00&\\fscx118\\fscy118)\\t(${d + 120},${d + 220},0.65,\\fscx100\\fscy100)`; break;
      case 'letter-glide': tag = `\\alpha&HFF&\\fscx52\\t(${d},${d + 260},0.5,\\alpha&H00&\\fscx100)`; break;
      case 'letter-rise': tag = `\\alpha&HFF&\\fscy58\\t(${d},${d + 190},0.5,\\alpha&H00&\\fscy100)`; break;
      case 'slide-left-by-character': tag = `\\alpha&HFF&\\fscx30\\t(${d},${d + 200},0.5,\\alpha&H00&\\fscx100)`; break;
      case 'wave': tag = `\\fscy100\\t(${d},${d + 130},0.55,\\fscy122\\frz${li % 2 ? 3 : -3})\\t(${d + 130},${d + 280},0.6,\\fscy100\\frz0)`; break;
      case 'construct-pop': tag = `\\alpha&HFF&\\fscx42\\fscy42\\frz-6\\t(${d},${d + 130},0.5,\\alpha&H00&\\fscx112\\fscy112\\frz1)\\t(${d + 130},${d + 240},0.65,\\fscx100\\fscy100\\frz0)`; break;
      case 'typewriter-wipe': tag = `\\alpha&HFF&\\t(${d},${d + 30},0.7,\\alpha&H00&)`; break;
      default: tag = `\\alpha&HFF&\\t(${d},${d + 140},0.5,\\alpha&H00&)`;
    }
    return `{\\1c${col}&${tag}}${ch}`;
  }).join('') + `{\\1c${primary}&\\fscx100\\fscy100\\frz0\\frx0\\alpha&H00&}`;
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


// ── Hover captions: ASS approximation of hover-captions.html engine ──
// Exact fonts/colours/sizes; ASS limits: marker sweep = thick purple
// outline, gradient = #b08068, glow = blurred outline, fade = \fad.
function hoverDialogues(e, tpl, ctx) {
  const { capX, capY, playW, playH, captionSize, captionOpacity, fmt, esc } = ctx;
  const ov = ctx.ov || {}; const name = tpl.name;
  const u = Math.min(playW, playH * 1.3) * (captionSize / 20);
  const base = { 'Word Cut':.12,'Marker Sweep':.13,'Negative keywords':.135,'Karaoke':.114,'Mozi':.138 }[name] || .12;
  const fs = Math.max(8, Math.round(base * u));
  const clean = (w) => String(w.word||'').replace(/[^\p{L}\p{N}]/gu,'');
  const kw = e.words.reduce((a,w)=>clean(w).length>=6&&(!a||w.word.length>a.word.length)?w:a,null);
  const split = (pg) => pg.length<2?[pg]:pg.length===2?[pg.slice(0,1),pg.slice(1)]:pg[0].word.length>=6?[pg.slice(0,1),pg.slice(1)]:[pg.slice(0,2),pg.slice(2)];
  const lines = (name==='Marker Sweep'||name==='Word Cut'||(name==='Negative keywords'&&!kw)) ? [e.words] : split(e.words);
  const family = (ov.primaryFont && /^[A-Za-z0-9 _-]+$/.test(ov.primaryFont)) ? ov.primaryFont : tpl.font;
  const out = [];
  e.words.forEach((w,i)=>{
    const stepStart = i===0 ? e.start : Math.max(e.start,w.start);
    const stepEnd = i+1<e.words.length ? Math.max(stepStart+0.05,e.words[i+1].start) : e.end;
    if (stepEnd<=stepStart) return;
    lines.forEach((line,li)=>{
      const y = Math.round(capY + (li-(lines.length-1)/2)*fs*1.15*((ov.lineSpacing||100)/100));
      const parts = line.map((q)=>{
        const gi = e.words.indexOf(q), active = gi===i, on = gi<=i;
        let text = q.word;
        if (ov.case==='uppercase'||(name!=='Word Cut'&&ov.case!=='lowercase'&&ov.case!=='asTyped')) text=text.toUpperCase();
        if (ov.case==='lowercase') text=text.toLowerCase();
        let fill = ov.textColor || '#ffffff', extra='';
        if (name==='Marker Sweep'){ if(!on) extra+='\\alpha&HFF&'; else if(active) extra+='\\fad(200,0)';
          if(q===kw&&on) extra+=`\\3c${hexToAss(ov.highlightColor||'#b7a6ee')}&\\bord${Math.max(2,Math.round(fs*.32))}\\shad0\\fscx132\\fscy132`; }
        if (name==='Negative keywords'){ fill = q===kw ? (ov.highlightColor||'#b08068') : fill;
          extra+=`\\3c${hexToAss(q===kw?'#d99678':'#ffffff',55)}&\\bord${Math.max(1,Math.round(fs*.08))}\\blur${(fs*.12).toFixed(1)}\\shad0`; }
        if (name==='Karaoke'){ if(active){fill=ov.highlightColor||'#16f52e';extra+='\\fscx127\\fscy127';}
          extra+=`\\3c${hexToAss('#000000')}&\\bord${Math.max(1,Math.round(fs*.16))}\\shad0`; }
        if (name==='Mozi'){ if(q===e.words[e.words.length-1]) fill=ov.highlightColor||'#16f52e';
          extra+=`\\3c${hexToAss('#000000')}&\\bord${Math.max(1,Math.round(fs*.16))}\\shad0`; }
        if (ov.underline) extra+='\\u1';
        return `{\\1c${hexToAss(fill,captionOpacity)}&${extra}}${esc(text)}`;
      });
      out.push(`Dialogue: 1,${fmt(stepStart)},${fmt(stepEnd)},Snipply,,0,0,0,,{\\an5\\pos(${capX},${y})\\fn${family}\\b${tpl.bold?1:0}\\fs${fs}}${parts.join(' ')}`);
    });
  });
  return out;
}

// ── Banger styles: ASS/libass approximation of the CaptionFX canvas spec ──
// Same page layout as the preview: a page holds as many real words as the
// style's sample, split across its lines in the same proportions, each line
// at its design x/y with its own font/size/colour (gradient -> hero colour),
// glow/stroke/shadow/box/highlight mapped to ASS tags, and the style's
// animation (rise/fade/pop/blur/slide/karaoke/mark/box) on the spoken word.
// ASS limits: no true gradient fill, no per-word \move inside a line
// (rise/slide approximated with alpha/scale), box/highlight are thick
// outline approximations, spread/sweep are approximated/omitted.
function bangerDialogues(e, tpl, ctx) {
  const { capX, capY, playW, playH, captionSize, captionOpacity, fmt, esc } = ctx;
  const ov = ctx.ov || {};
  const { anim: specAnim, lines: spec, frame } = tpl.banger;
  const anim = ov.animation || specAnim;
  const k = Math.min(playW / 360, playH / 180) * (captionSize / 20);
  const heroIdx = spec.reduce((a, l, i) => (l[2] > spec[a][2] ? i : a), 0);
  const total = spec.reduce((a, l) => a + l[0].split(' ').length, 0);
  let used = 0, cum = 0;
  let layout = spec.map((l, li) => {
    const sm = l[0].split(' '); cum += sm.length;
    const to = Math.round((cum / total) * e.words.length);
    const ws = e.words.slice(used, to).map((w, i) => ({ ...w, acc: (sm[i] || '').endsWith('*'), gi: used + i }));
    used = to; return { l, ws, li };
  }).filter((x) => x.ws.length);
  // Lines override: regroup the page words into 1/2/3 rows (row style =
  // spec lines in order, last repeats), stacked around the centre.
  if (ov.lines && ov.lines !== spec.length) {
    const flat = layout.flatMap((x) => x.ws);
    const L = Math.max(1, Math.min(3, ov.lines));
    const maxSize = Math.max(...spec.map((l) => l[2]));
    layout = [];
    for (let r = 0; r < L; r++) {
      const ws = flat.slice(Math.round((r * flat.length) / L), Math.round(((r + 1) * flat.length) / L));
      if (!ws.length) continue;
      const src = spec[Math.min(r, spec.length - 1)];
      const l = [...src]; l[4] = 0; l[5] = (r - (L - 1) / 2) * maxSize * 1.18;
      layout.push({ l, ws, li: Math.min(r, spec.length - 1) });
    }
  }
  const lineGap = (ov.lineSpacing || 100) / 100;
  const still = !ov.animation && (specAnim === 'karaoke' || specAnim === 'mark' || specAnim === 'box');
  const out = [];
  e.words.forEach((w, i) => {
    const stepStart = i === 0 ? e.start : Math.max(e.start, w.start);
    const stepEnd = i + 1 < e.words.length ? Math.max(stepStart + 0.05, e.words[i + 1].start) : e.end;
    if (stepEnd <= stepStart) return;
    if (frame) {
      const fx = Math.round(165 * k), fy = Math.round(38 * k);
      out.push(`Dialogue: 0,${fmt(stepStart)},${fmt(stepEnd)},Snipply,,0,0,0,,` +
        `{\\an5\\pos(${capX},${capY})\\1a&HFF&\\3c${hexToAss(frame)}&\\bord${Math.max(1, Math.round(1.2 * k))}\\shad0\\p1}` +
        `m ${-fx} ${-fy} l ${fx} ${-fy} l ${fx} ${fy} l ${-fx} ${fy}{\\p0}`);
    }
    for (const { l, ws, li } of layout) {
      const [, code, size, col, x, dy, ex = {}] = l;
      const f = parseFont(code, ex.w);
      const roleFont = li === heroIdx ? (ov.primaryFont || ov.font) : ov.secondaryFont;
      const family = roleFont && /^[A-Za-z0-9 _-]+$/.test(roleFont) ? roleFont : f.family;
      const bold = ov.bold != null ? ov.bold : f.weight >= 600;
      const italic = ov.italic != null ? ov.italic : f.italic;
      const underline = ov.underline != null ? ov.underline : !!ex.ul;
      const fs = Math.max(6, Math.round(size * k));
      const sample = l[0].replace(/\*/g, '');
      const caseFn = ov.case === 'uppercase' ? (t) => t.toUpperCase()
        : ov.case === 'lowercase' ? (t) => t.toLowerCase()
        : ov.case === 'asTyped' ? (t) => t
        : /[A-Z]/.test(sample) && sample === sample.toUpperCase()
          ? (t) => t.toUpperCase()
          : /[a-z]/.test(sample) && sample === sample.toLowerCase() ? (t) => t.toLowerCase() : (t) => t;
      let fsp = Math.round((ex.ls || 0) * k);
      if (ex.spread && ws.length > 1 && !ov.wordSpacing) {
        const est = ws.reduce((a, q) => a + q.word.length, 0) * size * 0.52;
        fsp += Math.max(0, Math.round(((ex.spread - est) / (ws.length - 1)) * k));
      }
      const lineX = Math.round(capX + x * k), lineY = Math.round(capY + dy * lineGap * k);
      // Background override: box behind the whole line / active word.
      if (ov.background === 'box' || ov.background === 'word') {
        const chars = ov.background === 'box'
          ? ws.reduce((a, q) => a + q.word.length + 1, 0)
          : (ws.find((q) => q.gi === i)?.word.length || 0);
        if (chars) {
          const bw = Math.round(chars * fs * 0.34), bh = Math.round(fs * 0.72);
          out.push(`Dialogue: 0,${fmt(stepStart)},${fmt(stepEnd)},Snipply,,0,0,0,,` +
            `{\\an5\\pos(${lineX},${lineY})\\1a&HFF&\\3c${hexToAss('#000000', 72)}&\\bord${bh}\\shad0\\p1}` +
            `m ${-bw} ${-bh} l ${bw} ${-bh} l ${bw} ${bh} l ${-bw} ${bh}{\\p0}`);
        }
      }
      const entry = ov.animation && i === 0 ? entryTag(ov.animation, true, 0, lineX, lineY) : '';
      const base = `\\an5` + (entry.includes('\\move(') ? '' : `\\pos(${lineX},${lineY})`) +
        `\\fn${family}\\b${bold ? 1 : 0}\\i${italic ? 1 : 0}${underline ? '\\u1' : ''}\\fs${fs}\\fsp${fsp}` +
        (ex.sx ? `\\fscx${Math.round(ex.sx * 100)}` : '') +
        (ex.r ? `\\frz${(-ex.r * 57.3).toFixed(1)}` : '');
      const parts = ws.map((q) => {
        const word = esc(caseFn(q.word));
        const on = q.gi <= i, active = q.gi === i;
        if (!on && !still) return `{\\alpha&HFF&}${word}{\\alpha&H00&}`;
        let fill = q.acc && ex.a ? ex.a : firstColor(col);
        if (q.acc && ex.cycle) fill = ex.cycle[0];
        let semantic = null;
        if (tpl.name === 'Real Shamani') {
          semantic = semanticWordColor(q.word, { bad: '#ff2a2a', good: '#14ff44', clue: '#1a8cff' });
          fill = semantic || '#ffffff';
        }
        const isAccent = q.acc || !!semantic;
        if (isAccent && ov.highlightColor) fill = ov.highlightColor;
        else if (!isAccent && ov.textColor) fill = ov.textColor;
        if (specAnim === 'karaoke' && !ov.animation && !on) fill = ex.dim || '#888888';
        if (specAnim === 'karaoke' && !ov.animation && on && ov.highlightColor) fill = ov.highlightColor;
        if (active && ov.highlightColor) fill = ov.highlightColor; // spoken-word highlight
        let tag = `\\1c${hexToAss(fill, captionOpacity)}&`;
        if (ov.stroke != null || ov.shadow != null) {
          const bord = ov.stroke != null ? Math.round(fs * (ov.stroke / 100) * 0.30)
            : Math.max(0, Math.round(0.6 * k));
          const shad = ov.shadow != null ? Math.round(fs * (ov.shadow / 100) * 0.25)
            : Math.max(0, Math.round(0.8 * k));
          tag += `\\3c${hexToAss('#000000', 85)}&\\bord${bord}\\shad${shad}`;
          if (ex.box) tag += `\\3c${hexToAss(ov.highlightColor || firstColor(ex.box), 92)}&\\bord${Math.max(2, Math.round((ex.pad || 12) * k * 0.55))}`;
        } else if (ex.box) {
          tag += `\\3c${hexToAss(ov.highlightColor || firstColor(ex.box), 92)}&\\bord${Math.max(2, Math.round((ex.pad || 12) * k * 0.55))}\\shad0`;
        } else if ((specAnim === 'box' && active) || (specAnim === 'mark' && on)) {
          tag += `\\3c${hexToAss(ov.highlightColor || ex.hl || '#2563ff')}&\\bord${Math.max(2, Math.round(size * k * 0.32))}\\shad0`;
        } else if (ex.gl) {
          tag += `\\3c${hexToAss(q.acc && ov.highlightColor ? ov.highlightColor : q.acc ? fill : firstColor(ex.gl))}&\\bord${Math.max(1, Math.round(2.2 * k))}\\blur${(3 * k).toFixed(1)}\\shad0`;
        } else if (ex.st) {
          tag += `\\3c${hexToAss(ex.st)}&\\bord${Math.max(1, Math.round(1.5 * k))}\\shad${Math.max(0, Math.round(k))}`;
        } else {
          tag += `\\3c${hexToAss('#000000', 70)}&\\bord${Math.max(0, Math.round(0.6 * k))}` +
            `\\shad${ex.sh || ex.sh2 ? Math.max(1, Math.round(2 * k)) : Math.max(0, Math.round(0.8 * k))}`;
        }
        if (active && !still) {
          if (ov.animation) {
            if (LETTER_ANIMS.has(ov.animation)) {
              return letterSplit(word, ov.animation, hexToAss(fill, captionOpacity), hexToAss(fill, captionOpacity));
            }
            tag += activeAnimExtra(ov.animation) +
              '\\fscx100\\fscy100\\t(0,110,0.5,\\fscx114\\fscy114)\\t(110,230,0.7,\\fscx100\\fscy100)';
          } else if (anim === 'rise') tag += '\\alpha&HFF&\\fscy70\\t(0,320,0.5,\\alpha&H00&\\fscy100)';
          else if (anim === 'slide') tag += '\\alpha&HFF&\\fscx35\\t(0,320,0.5,\\alpha&H00&\\fscx100)';
          else if (anim === 'pop') tag += '\\alpha&H60&\\fscx50\\fscy50\\t(0,180,0.5,\\alpha&H00&\\fscx112\\fscy112)\\t(180,300,0.7,\\fscx100\\fscy100)';
          else if (anim === 'blur') tag += `\\alpha&HFF&\\blur${(9 * k).toFixed(1)}\\t(0,340,0.5,\\alpha&H00&\\blur0)`;
          else tag += '\\alpha&HFF&\\t(0,300,0.5,\\alpha&H00&)'; // fade
        }
        if (active && ov.effect && ov.effect !== 'none') {
          const hl = hexToAss(ov.highlightColor || fill, captionOpacity);
          if (ov.effect === 'pop') tag += '\\fscx100\\fscy100\\t(0,120,0.5,\\fscx122\\fscy122)\\t(120,240,0.7,\\fscx100\\fscy100)';
          else if (ov.effect === 'letter_pop') tag += '\\frz-4\\fscx90\\fscy90\\t(0,130,0.5,\\frz2\\fscx118\\fscy118)\\t(130,260,0.7,\\frz0\\fscx100\\fscy100)';
          else if (ov.effect === 'glow') tag += `\\3c${hl}&\\bord${Math.max(2, Math.round(3 * k))}\\blur${(6 * k).toFixed(1)}`;
          else if (ov.effect === 'fade_in') tag += '\\alpha&HFF&\\t(0,320,0.55,\\alpha&H00&)';
          else if (ov.effect === 'fade_out') tag += '\\alpha&H00&\\t(120,420,0.6,\\alpha&HB0&)';
          else if (ov.effect === 'flicker') tag += '\\alpha&H00&\\t(0,50,0.7,\\alpha&HC0&)\\t(50,100,0.7,\\alpha&H00&)\\t(100,150,0.7,\\alpha&H80&)\\t(150,220,0.6,\\alpha&H00&)';
          else if (ov.effect === 'glitter') tag += `\\3c${hl}&\\bord${Math.max(1, Math.round(2 * k))}\\blur${(4 * k).toFixed(1)}\\alpha&H00&\\t(0,90,0.6,\\alpha&H60&)\\t(90,180,0.6,\\alpha&H00&)\\t(180,270,0.6,\\alpha&H60&)\\t(270,360,0.6,\\alpha&H00&)`;
        }
        return `{${tag}}${word}`;
      });
      const joiner = ov.wordSpacing ? ' ' + '\\h'.repeat(Math.max(1, Math.round(ov.wordSpacing / 5))) : ' ';
      out.push(`Dialogue: 1,${fmt(stepStart)},${fmt(stepEnd)},Snipply,,0,0,0,,${entry}{${base}}${parts.join(joiner)}`);
    }
  });
  return out;
}

// style: { textColor, highlightColor, font, captionSize, captionOpacity,
//   aspectRatio, captionStyle, customize:{font,weight,textColor,case,animation},
//   autoHook:{ enabled, type:'viral'|'headline', text, showHookOnly } }
function buildAssFile(destPath, whisperData, start, end, style = {}) {
  const words = Array.isArray(whisperData?.words) ? whisperData.words : [];
  const segments = Array.isArray(whisperData?.segments) ? whisperData.segments : [];
  const tpl = applyCustomize(style.autoEdit ? resolveAutoEditCaptionStyle(style.captionStyle) : resolveCaptionStyle(style.captionStyle), {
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
  // Word timestamps preferred; segment text is the fallback (also when the
  // words array exists but has nothing inside this clip's range).
  let effectiveWords = words.filter((w) => w && String(w.word || '').trim()
    && Number.isFinite(Number(w.start)) && Number.isFinite(Number(w.end)));
  if (!effectiveWords.some((w) => (w.end ?? 0) > start && (w.start ?? 0) < end)) {
    const fromSegments = wordsFromSegments(segments);
    if (fromSegments.length) effectiveWords = fromSegments;
    else if (!effectiveWords.length && String(whisperData?.text || '').trim() && clipDur > 0) {
      effectiveWords = wordsFromSegments([{ start, end, text: whisperData.text }]);
    }
  }
  if (effectiveWords.length > 0) {
    const inRange = effectiveWords.filter((w) => (w.end ?? 0) > start && (w.start ?? 0) < end);
    const maxLines = Math.max(1, Math.min(3, Math.round(Number(style.captionLines) || 1)));
    const perLine = tpl ? tpl.per : 4;
    const lines = groupWords(inRange, tpl && tpl.banger ? perLine : perLine * maxLines,
      tpl && tpl.banger ? 1000 : (tpl && tpl.per > 4 ? 42 : 18) * maxLines);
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
  }
  events = events.filter((e) => e.text && e.end > e.start && e.end - e.start >= 0.08);

  const hook = style.autoHook && style.autoHook.enabled && style.autoHook.text
    ? style.autoHook : null;
  // No caption events = no burned captions. Return null so the caller can
  // fail clearly instead of shipping an uncaptioned clip (hook-only mode
  // explicitly chosen by the user is the one exception).
  if (events.length === 0 && !(hook && hook.showHookOnly)) return null;
  if (hook && hook.showHookOnly) events = [];

  const ratio = style.aspectRatio || '9:16';
  const { w: playW, h: playH } = getAspectDimensions(ratio);
  const scale = playH / 1280;
  // Visibility safeguards: burned captions must actually be readable.
  const captionSize = clampNum(style.captionSize, 14, 40, 20); // 20 = default size
  const captionOpacity = clampNum(style.captionOpacity, 60, 100, 100);
  const requestedFont = String(style.font || (tpl && tpl.font) || 'DejaVu Sans').replace(/[',]/g, ' ').trim() || 'DejaVu Sans';
  // Exact template fonts: 'Inter ExtraBold' = Inter 800, 'Cause Black' =
  // Cause 900 (SIL OFL), 'TeX Gyre Heros' = GUST OTF installed in Dockerfile.
  // ASS has only a bold flag, so libass/fontconfig picks the heaviest face.
  const assFont = (f) => f === 'Inter ExtraBold' ? 'Inter' : f === 'Cause Black' ? 'Cause' : f;
  const baseFont = assFont(requestedFont);
  const textColor = style.textColor || (tpl && tpl.text) || '#ffffff';
  const highlightColor = style.highlightColor || (tpl && tpl.hi) || '#ffd600';
  const highlight2Color = style.highlight2Color || (tpl && tpl.hi2) || highlightColor;

  const primary = hexToAss(textColor, captionOpacity);
  const highlight = hexToAss(highlightColor, captionOpacity);
  const highlight2 = hexToAss(highlight2Color, captionOpacity);
  const boxed = tpl && (tpl.box || tpl.pill || tpl.backdrop || tpl.chip || tpl.bar || tpl.bg);
  const outlineCol = tpl && tpl.bg ? hexToAss(tpl.bg, 100)
    : tpl && tpl.box ? hexToAss(tpl.hi, 100)
    : tpl && tpl.chip ? hexToAss('#facc15', 100)
    : tpl && tpl.bar ? hexToAss('#ffffff', 100)
    : tpl && tpl.backdrop ? hexToAss('#000000', 78)
    : tpl && tpl.pill ? hexToAss('#000000', 62)
    : hexToAss((tpl && tpl.outline) || '#000000', captionOpacity);
  const backCol = tpl && tpl.glow ? hexToAss(tpl.glowColor || tpl.hi, 55) : '&H7F000000';

  const fontSize = Math.max(Math.round(playH * 0.042), Math.round(54 * (captionSize / 20) * scale * (tpl && tpl.scale ? tpl.scale : 1))); // big, clearly visible burned captions
  const outline = style.captionStroke != null && style.captionStroke !== ''
    ? Math.max(0, Math.round(fontSize * (clampNum(style.captionStroke, 0, 100, 0) / 100) * 0.30))
    : tpl && tpl.stroke ? Math.max(1, Math.round(fontSize * tpl.stroke * 0.35)) : Math.max(2, Math.round(5 * scale));
  const captionShadow = clampNum(style.captionShadow, 0, 100, 0);
  const shadow = (tpl && tpl.halo ? Math.round(3 * scale) : tpl && tpl.glow ? Math.round(6 * scale)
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
  const clamp01 = (n) => Math.min(0.92, Math.max(0.08, n));
  const capX = hasPos ? Math.round(clamp01(posIn.x) * playW) : tpl && tpl.alignLeft ? Math.round(playW*0.08) : Math.round(playW / 2);
  const capY = hasPos ? Math.round(clamp01(posIn.y) * playH)
    : tpl && tpl.posY ? Math.round(tpl.posY*playH) : Math.round(playH - marginV - fontSize * 0.55);

  for (const e of events) {
    if (tpl && (tpl.banger || tpl.hover) && Array.isArray(e.words) && e.words.length) {
      dialogues.push(...(tpl.hover ? hoverDialogues : bangerDialogues)(e, tpl,
        { capX, capY, playW, playH, captionSize, captionOpacity, fmt, esc,
          ov: {
            primaryFont: style.primaryFont || null,
            secondaryFont: style.secondaryFont || null,
            font: style.font || null,
            textColor: style.textColor || null,
            highlightColor: style.highlightColor || null,
            bold: style.fontWeight === 'bold' ? true : style.fontWeight === 'normal' ? false : null,
            italic: style.captionItalic ?? null,
            underline: style.captionUnderline ?? null,
            stroke: style.captionStroke ?? null,
            shadow: style.captionShadow ?? null,
            case: style.captionCase || '',
            animation: style.animation || '',
            lines: style.captionLines ? Math.max(1, Math.min(3, Math.round(style.captionLines))) : null,
            wordSpacing: clampNum(style.captionWordSpacing, 0, 40, 0),
            lineSpacing: clampNum(style.captionLineSpacing, 60, 160, 100),
            effect: style.captionEffect || 'none',
            background: style.captionBackground || null,
          } }));
      continue;
    }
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
        if (tpl.effect === 'semantic') {
          // Same size inline for every word (red included — never a hero).
          // Spoken word: small motion-blur swing only (max 104%).
          const sem = semanticWordColor(x.word, tpl.semantic);
          const col = sem ? hexToAss(sem, captionOpacity) : primary;
          if (j === i) {
            return `{\\1c${col}&\\3c${hexToAss('#ffffff', 45)}&\\blur8\\frz-5\\fscx92\\fscy92\\t(0,150,0.5,\\blur1\\frz2\\fscx104\\fscy104)\\t(150,270,0.65,\\blur0\\frz0\\fscx100\\fscy100)}${word}{\\1c${primary}&\\3c${outlineCol}&\\fscx100\\fscy100\\frz0\\blur0}`;
          }
          return sem ? `{\\1c${col}&}${word}{\\1c${primary}&}` : word;
        }
        if (tpl.effect === 'keyword' && isKeyword(x.word)) {
          const ks = tpl.keywordScale ? Math.round(100 * (1 + tpl.keywordScale)) : 100;
          const ka = tpl.keywordScale ? Math.round(100 * (1 + tpl.keywordScale + 0.10)) : 100;
          const accent = tpl.accentFont ? `\\fn${assFont(tpl.accentFont)}${tpl.accentFont === 'Cause Black' ? '\\b1' : ''}${tpl.accentItalic ? '\\i1' : ''}` : '';
          const reset = `{\\1c${primary}&\\fscx100\\fscy100\\fn${baseFont}\\i0}`;
          return j === i
            ? `{${accent}${activeTag({ col: highlight, primary, sc: ka, stepMs: (stepEnd - stepStart) * 1000, wordMs: (w.end - w.start) * 1000 })}}${word}${reset}`
            : `{${accent}\\1c${highlight}&\\fscx${ks}\\fscy${ks}}${word}${reset}`;
        }
        if (j === i) {
          const col = tpl.box || tpl.chip ? hexToAss(tpl.boxText || '#000000', captionOpacity) : highlight;
          const anim = tpl.entry || 'pop';
          const sc = tpl.activeScale ? Math.round(100 * (1 + tpl.activeScale)) : 112;
          const stepMs = (stepEnd - stepStart) * 1000;
          const wordMs = Math.max(60, (w.end - w.start) * 1000);
          if (tpl.effect === 'elastic') {
            return `{\\1c${primary}&\\fscx130\\fscy75\\t(0,150,0.5,\\1c${col}&\\fscx96\\fscy108)\\t(150,290,0.7,\\fscx104\\fscy104)}${word}{\\1c${primary}&\\fscx100\\fscy100}`;
          }
          if (LETTER_ANIMS.has(anim) && !tpl.wipe) return letterSplit(word, anim, col, primary);
          if (anim === 'pulsing-dot') {
            // Only continuous motion: pulse scale rhythmically while spoken.
            let pulse = `\\1c${col}&\\fscx104\\fscy104`;
            for (let t = 0; t < Math.min(stepMs, 2400); t += 150) {
              pulse += `\\t(${t},${t + 75},0.55,\\fscx120\\fscy120)\\t(${t + 75},${t + 150},0.55,\\fscx104\\fscy104)`;
            }
            return `{${pulse}}${word}{\\1c${primary}&\\fscx100\\fscy100}`;
          }
          if (anim === 'highlight') {
            // Held emphasis: highlight colour + glow held for the word.
            return `{\\1c${col}&\\3c${col}&\\fscx114\\fscy114\\blur2\\t(0,90,0.55,\\blur6)}${word}{\\1c${primary}&\\3c${outlineCol}&\\fscx100\\fscy100\\blur0}`;
          }
          if (anim === 'color-transition') {
            const ms = Math.max(140, Math.min(340, Math.round(stepMs * 0.8)));
            return `{\\1c${primary}&\\fscx103\\fscy103\\t(0,${ms},0.6,\\1c${col}&)}${word}{\\1c${primary}&\\fscx100\\fscy100}`;
          }
          if (anim === 'elastic') {
            return `{\\1c${primary}&\\fscx62\\fscy122\\t(0,140,0.5,\\1c${col}&\\fscx124\\fscy86)\\t(140,250,0.65,\\fscx94\\fscy107)\\t(250,370,0.65,\\fscx106\\fscy104)}${word}{\\1c${primary}&\\fscx100\\fscy100}`;
          }
          if (anim === 'none') return `{\\1c${col}&}${word}{\\1c${primary}&}`;
          return `{${activeAnimExtra(anim)}${activeTag({ col, primary, sc, stepMs, wordMs, wipe: !!tpl.wipe })}}${word}{\\1c${primary}&\\fscx100\\fscy100\\blur0\\alpha&H00&}`;
        }
        if (tpl.entry === 'blur-reveal-random' && j > i) {
          // Neighbours not yet revealed stay blurred (random order itself
          // is a preview behaviour; ASS steps run in speaking order).
          return `{\\blur8\\alpha&H70&}${word}{\\blur0\\alpha&H00&}`;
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
      if (tpl.halo) {
        // Big soft cyan/teal halo behind the phrase (no card): same phrase,
        // blurred teal copy on layer 0, swinging/popping with the entry.
        const haloText = esc(e.words.map((x) => caseWord(x.word)).join(' '));
        dialogues.push(`Dialogue: 0,${fmt(stepStart)},${fmt(stepEnd)},Snipply,,0,0,0,,${entry.includes('\\move(') ? '{\\an5}' : ''}${entry}{\\1c${hexToAss(tpl.glowColor || '#00d9c0', 85)}&\\3c${hexToAss(tpl.glowColor || '#00d9c0', 85)}&\\bord7\\blur16\\alpha&H55&}${haloText}`);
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
  const placement = `{\\an${tpl && tpl.alignLeft && !hasPos ? 4 : 5}\\pos(${capX},${capY})}`;
  const body = dialogues.map((line) => (line.includes(',Snipply,') && !line.includes('\\move(') && !line.includes('\\pos(')
    ? line.replace(/^((?:[^,]*,){9})/, (_, prefix) => prefix + placement) : line)).join('\n');
  fs.writeFileSync(destPath, header + body + '\n', 'utf8');
  return destPath;
}

async function burnCaptions(inputPath, assPath, outputPath) {
  // Logged so production runs show the exact render command used per clip.
  const cmd = `ffmpeg -i "${inputPath}" -vf "ass=${assPath}" -c:v libx264 -profile:v high -pix_fmt yuv420p -preset veryfast -crf 20 -c:a copy -movflags +faststart -threads 1 "${outputPath}" -y`;
  console.log(`[captions] ffmpeg: ${cmd}`);
  await execAsync(cmd, { timeout: 10 * 60 * 1000 });
  return outputPath;
}

module.exports = { buildAssFile, burnCaptions, groupWords, wordsFromSegments, hexToAss, CAPTION_FONTS, semanticWordColor };
