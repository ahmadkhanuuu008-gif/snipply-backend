// Auto Edit — exact template recreation of Ahmad's reference edit.
// Measured from reference (720x1280, 16.9s): lime #DEFD55, keyword cap-height
// ~58px@720w (8.1% width), small words ~24px, caption block left x=8%,
// baseline y~40%; giant word y~24% size ~118px; circle centre (50%,38%)
// diameter 64% width; REC corners inset 6%; warning bars w=74% h=3.4%
// dark-red #5A0008 at y 63%/70.5%; payoff y~79%. Grade: crushed blacks,
// contrast ~1.12, saturation ~1.08, warm, strong inner vignette.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);
const SFX = require('./autoEditSfx');

const LIME = '#E0FF5B';
const STOP = new Set('the a an and or to of in on for with you your yours is are be being it its this that if then so as at by from have has had do does did will would can could i we they he she them us our my me'.split(' '));
const esc = (s) => String(s || '').replace(/[{}]/g, '').replace(/\n/g, ' ');
const fmt = (sec) => { const cs = Math.round(Math.max(0, sec) * 100); const s = Math.floor(cs / 100);
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`; };
function hexToAss(hex, alpha = 0) { const m = /^#([0-9a-f]{6})$/i.exec(hex); const rgb = m ? m[1] : 'ffffff';
  return `&H${alpha.toString(16).padStart(2, '0')}${rgb.slice(4, 6)}${rgb.slice(2, 4)}${rgb.slice(0, 2)}`.toUpperCase(); }
const title = (w) => w ? w[0].toUpperCase() + w.slice(1) : w;

function groupPhrases(words) {
  const phrases = []; let cur = [];
  for (const w of words) {
    const word = String(w.word || '').trim(); if (!word) continue;
    cur.push({ word, start: w.start, end: w.end });
    const chars = cur.reduce((a, x) => a + x.word.length + 1, 0);
    if (cur.length >= 5 || chars > 26 || /[.!?]$/.test(word)) { phrases.push(cur); cur = []; }
  }
  if (cur.length) phrases.push(cur);
  return phrases;
}
function pickKeyword(phrase) {
  let best = 0, score = -1;
  phrase.forEach((w, i) => { const clean = w.word.replace(/[^a-z0-9]/gi, '').toLowerCase();
    const s = (STOP.has(clean) ? 0 : clean.length) + (/\d/.test(clean) ? 6 : 0);
    if (s > score) { score = s; best = i; } });
  return best;
}

// Deterministic edit plan; optional Groq LLM refinement for keywords/pain points.
async function buildPlan(words, duration) {
  const phrases = groupPhrases(words).map((p) => ({ words: p, start: p[0].start,
    end: p[p.length - 1].end, keyword: pickKeyword(p) }));
  const D = duration;
  // Template sequence proportions from reference, capped for longer videos.
  const t = {
    glitch: Math.min(Math.max(D * 0.27, 3.5), 7),
    circleStart: Math.min(Math.max(D * 0.36, 5), 10),
    circleEnd: Math.min(Math.max(D * 0.48, 7), 14),
    recStart: Math.min(Math.max(D * 0.48, 7), 14),
    payoffStart: Math.max(D - Math.min(2.6, D * 0.16), D * 0.8),
  };
  if (D < 8) { t.glitch = D * 0.27; t.circleStart = D * 0.36; t.circleEnd = D * 0.48; t.recStart = t.circleEnd; t.payoffStart = D * 0.84; }
  // Pain points: question-like / negative phrases in REC segment, else split phrases.
  const mid = phrases.filter((p) => p.start >= t.recStart && p.start < t.payoffStart);
  let pains = mid.filter((p) => /\?|how|what|why|never|no |not |fail|stress|hard|wrong/i.test(p.words.map((w) => w.word).join(' ')))
    .slice(0, 2).map((p) => ({ text: p.words.map((w) => w.word).join(' ').replace(/[.!]+$/, '') + (/\?$/.test(p.words[p.words.length-1].word) ? '' : '?'), start: p.start }));
  if (pains.length < 2 && mid.length) {
    for (const p of mid) { if (pains.length >= 2) break;
      const text = p.words.map((w) => w.word).join(' ').replace(/[.!?]+$/, '') + '?';
      if (!pains.some((x) => x.text === text)) pains.push({ text, start: p.start }); }
  }
  pains = pains.slice(0, 2);
  const giantPhrase = phrases.find((p) => p.start >= t.glitch - 1.2) || phrases[Math.floor(phrases.length / 3)] || phrases[0];
  const plan = { phrases, t, pains,
    giantWord: giantPhrase ? (giantPhrase.words[giantPhrase.keyword].word.replace(/[.!?,]+$/, '')) : '',
    giantStart: t.glitch, zooms: [], sfx: [] };
  // Punch zooms at phrase starts (reference: zoom on emphasis/sentence starts)
  phrases.forEach((p, i) => { if (i % 2 === 0 || p.start >= t.payoffStart) plan.zooms.push({ start: p.start, scale: p.start >= t.payoffStart ? 1.16 : 1.12 }); });
  plan.sfx.push({ at: t.glitch, name: 'woosh', vol: 0.3 }, { at: t.glitch + 0.12, name: 'impact', vol: 0.2 },
    { at: t.circleStart, name: 'bubble', vol: 0.2 }, { at: t.recStart, name: 'clicks', vol: 0.3, trim: 0.35 },
    { at: Math.max(0, t.payoffStart - 0.7), name: 'charge', vol: 0.28, trim: 0.8 },
    { at: t.payoffStart, name: 'impact', vol: 0.22 });
  pains.forEach((p) => plan.sfx.push({ at: p.start, name: 'impact', vol: 0.32 }));
  phrases.forEach((p) => { const kw = p.words[p.keyword]; if (kw) plan.sfx.push({ at: kw.start, name: 'pop', vol: 0.12 }); });
  // Optional LLM keyword refinement (free Groq), deterministic fallback above.
  try {
    if (process.env.GROQ_API_KEY && phrases.length > 2) {
      const Groq = require('groq-sdk');
      const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
      const list = phrases.map((p, i) => `${i}: ${p.words.map((w) => w.word).join(' ')}`).join('\n');
      const r = await Promise.race([groq.chat.completions.create({ model: 'llama-3.1-8b-instant', temperature: 0,
        messages: [{ role: 'user', content: `For each numbered phrase pick the single most important keyword index within the phrase (0-based). Reply ONLY JSON array of numbers, same length.\n${list}` }] }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('llm timeout')), 8000))]);
      const arr = JSON.parse((r.choices[0].message.content.match(/\[[\d,\s]+\]/) || ['[]'])[0]);
      arr.forEach((k, i) => { if (phrases[i] && Number.isInteger(k) && phrases[i].words[k]) phrases[i].keyword = k; });
    }
  } catch (e) { /* deterministic plan stands */ }
  return plan;
}

function buildAss(plan, W, H, duration, limeCaptions = true) {
  const u = W / 720; // unit scale from measured 720-wide reference
  const giantSize = Math.round(Math.min(165, 720 * 0.92 / Math.max(4, (plan.giantWord || '').length * 0.60)) * u);
  const head = `[Script Info]\nScriptType: v4.00+\nPlayResX: ${W}\nPlayResY: ${H}\nWrapStyle: 2\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: AE,Archivo Black,48,${hexToAss('#FFFFFF')},${hexToAss('#FFFFFF')},${hexToAss('#000000')},${hexToAss('#000000', 128)},-1,0,0,0,100,100,0,0,1,0,1,7,0,0,0,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`;
  const ev = [];
  const pop = (ms) => `\\fscx55\\fscy55\\alpha&H40&\\t(0,${ms},0.45,\\fscx108\\fscy108\\alpha&H00&)\\t(${ms},${ms + 90},0.7,\\fscx100\\fscy100)`;
  // Lime Pop phrases: reveal word-by-word, layout stable via alpha placeholders.
  // Skipped when a caption-studio style is picked: its captions render via
  // captions.buildAssFile (exact spec) as a second ASS pass; Auto Edit
  // zooms/grade/graphics/SFX stay.
  if (limeCaptions) plan.phrases.forEach((p, pi) => {
    const payoff = p.start >= plan.t.payoffStart;
    const kwWord = p.words[p.keyword].word.replace(/[.!?,]+$/, '');
    const kwSize = Math.round(Math.min(165, (W * 0.86) / Math.max(4, kwWord.length * 0.60) / u, Math.max(92, 720 / Math.max(4, kwWord.length * 0.60))) * u);
    const smSize = Math.round(kwSize * 0.42);
    const yBase = H * 0.55;
    const estW = kwWord.length * kwSize * 0.60;
    const x = Math.max(W * 0.06, (W - estW) / 2);
    for (let step = 0; step < p.words.length; step++) {
      const start = p.words[step].start;
      const nextStart = pi + 1 < plan.phrases.length ? plan.phrases[pi + 1].start : duration;
      const end = step + 1 < p.words.length ? p.words[step + 1].start : Math.min(duration, nextStart, p.end + 0.3);
      if (end <= start) continue;
      const before = p.words.slice(0, p.keyword), kw = p.words[p.keyword], after = p.words.slice(p.keyword + 1);
      const wordTag = (w, idx, isKw) => {
        const shown = idx <= step;
        if (!shown) return `{\\alpha&HFF&}${esc(isKw ? title(w.word) : w.word.toLowerCase())}`;
        const fresh = idx === step;
        if (isKw) return `{\\fs${kwSize}\\1c${hexToAss(LIME)}\\bord${Math.round(2*u)}\\3c${hexToAss(LIME, 170)}\\blur0\\shad0${fresh ? pop(150) : ''}}${esc(title(w.word.replace(/[.!?,]+$/, '')))}{\\r}`;
        return `{\\fs${smSize}\\1c${hexToAss('#FFFFFF')}\\bord0\\blur0\\shad${Math.round(2*u)}${fresh ? pop(130) : ''}}${esc(w.word.toLowerCase())}{\\r}`;
      };
      if (before.length) ev.push(`Dialogue: 2,${fmt(start)},${fmt(end)},AE,,0,0,0,,{\\an4\\pos(${Math.round(x)},${Math.round(yBase - kwSize * 0.98)})}${before.map((w, i) => wordTag(w, i, false)).join(' ')}`);
      ev.push(`Dialogue: 2,${fmt(start)},${fmt(end)},AE,,0,0,0,,{\\an4\\pos(${Math.round(x)},${Math.round(yBase)})}${wordTag(kw, p.keyword, true)}`);
      if (after.length) ev.push(`Dialogue: 2,${fmt(start)},${fmt(end)},AE,,0,0,0,,{\\an4\\pos(${Math.round(x + estW * 0.45)},${Math.round(yBase + kwSize * 0.80)})}${after.map((w, i) => wordTag(w, p.keyword + 1 + i, false)).join(' ')}`);
    }
  });
  const { t } = plan; const u2 = W / 720;
  // Giant word at glitch (top, huge lime, behind-head look = top layer text)
  if (plan.giantWord) ev.push(`Dialogue: 1,${fmt(t.glitch)},${fmt(Math.min(duration, t.circleStart))},AE,,0,0,0,,{\\an8\\pos(${Math.round(W/2)},${Math.round(H*0.16)})\\fs${giantSize}\\1c${hexToAss(LIME)}\\bord${Math.round(3*u)}\\3c${hexToAss(LIME,100)}\\blur0${pop(180)}}${esc(plan.giantWord)}`);
  // Circle outline
  const cx = W / 2, cy = H * 0.405, r = W * 0.29, k = 0.5523 * r;
  const circle = `m 0 ${r} b 0 ${r-k} ${r-k} 0 ${r} 0 b ${r+k} 0 ${2*r} ${r-k} ${2*r} ${r} b ${2*r} ${r+k} ${r+k} ${2*r} ${r} ${2*r} b ${r-k} ${2*r} 0 ${r+k} 0 ${r}`;
  ev.push(`Dialogue: 3,${fmt(t.circleStart)},${fmt(t.circleEnd)},AE,,0,0,0,,{\\an7\\pos(${Math.round(cx-r)},${Math.round(cy-r)})\\p1\\bord${Math.max(2,Math.round(3*u))}\\3c${hexToAss('#FFE9C4')}\\1a&HFF&\\shad0}${circle}{\\p0}`);
  // REC corners + label
  const ix = W * 0.069, iy = H * 0.068, L = W * 0.076;
  const bw2 = Math.max(2, Math.round(2*u));
  const fw = Math.round(W - 2 * ix), fh = Math.round(H * 0.86 - iy); // inset frame size
  const rect = (x,y,w,h) => `m ${Math.round(x)} ${Math.round(y)} l ${Math.round(x+w)} ${Math.round(y)} l ${Math.round(x+w)} ${Math.round(y+h)} l ${Math.round(x)} ${Math.round(y+h)}`;
  const corners = [rect(0,0,L,bw2),rect(0,0,bw2,L),rect(fw-L,0,L,bw2),rect(fw-bw2,0,bw2,L),
    rect(0,fh-bw2,L,bw2),rect(0,fh-L,bw2,L),rect(fw-L,fh-bw2,L,bw2),rect(fw-bw2,fh-L,bw2,L)].join(' ');
  ev.push(`Dialogue: 3,${fmt(t.recStart)},${fmt(t.payoffStart)},AE,,0,0,0,,{\\an7\\pos(${Math.round(ix)},${Math.round(iy)})\\p1\\bord${Math.max(2,Math.round(3*u))}\\3c${hexToAss('#FFFFFF',40)}\\1a&HFF&\\shad0}${corners}{\\p0}`);
  ev.push(`Dialogue: 3,${fmt(t.recStart)},${fmt(t.payoffStart)},AE,,0,0,0,,{\\an7\\pos(${Math.round(ix + 8*u)},${Math.round(iy + L + 12*u)})\\fs${Math.round(20*u)}\\1c${hexToAss('#FFFFFF')}\\bord0\\shad0}{\\1c${hexToAss('#FF2A2A')}}●{\\r} REC`);
  // Red warning bars stacking
  plan.pains.forEach((pain, i) => {
    const bw = W * 0.644, bh = H * 0.070, bx = (W - bw) / 2, by = H * (0.63 + i * 0.085);
    const end = t.payoffStart;
    ev.push(`Dialogue: 3,${fmt(pain.start)},${fmt(end)},AE,,0,0,0,,{\\an7\\pos(${Math.round(bx)},${Math.round(by)})\\p1\\bord0\\1c${hexToAss('#3E030D',10)}\\shad0\\fad(120,0)}m 0 0 l ${Math.round(bw)} 0 l ${Math.round(bw)} ${Math.round(bh)} l 0 ${Math.round(bh)}{\\p0}`);
    const icon = i === 0 ? '⚠' : '✕';
    ev.push(`Dialogue: 4,${fmt(pain.start)},${fmt(end)},AE,,0,0,0,,{\\an4\\pos(${Math.round(bx + 18*u)},${Math.round(by + bh/2)})\\fs${Math.round(Math.min(42, (bw / Math.max(8, pain.text.length)) / 0.62) * u)}\\1c${hexToAss('#FFFFFF')}\\bord0\\shad0\\fad(120,0)}${icon}  ${esc(pain.text)}`);
  });
  // Payoff: big lime end keyword, like the preview's final VIRAL-style word.
  const lastPhrase = plan.phrases[plan.phrases.length - 1];
  if (limeCaptions && lastPhrase) {
    const payoffWord = lastPhrase.words[lastPhrase.keyword].word.replace(/[.!?,]+$/, '');
    const payoffSize = Math.round(Math.max(110, Math.min(190, 720 / Math.max(4, payoffWord.length * 0.58))) * u);
    ev.push(`Dialogue: 4,${fmt(t.payoffStart)},${fmt(duration)},AE,,0,0,0,,{\\an5\\pos(${Math.round(W/2)},${Math.round(H*0.79)})\\fs${payoffSize}\\1c${hexToAss(LIME)}\\bord${Math.round(3*u)}\\3c${hexToAss(LIME,120)}\\blur0${pop(170)}}${esc(title(payoffWord))}`);
  }
  return head + ev.join('\n') + '\n';
}

function zoomExpr(plan, duration) {
  // Base 1.0; punch to scale over 0.35s at zoom starts, hold 0.9s, ease back.
  let expr = '1';
  for (const z of plan.zooms.slice(0, 24)) {
    const s = z.start.toFixed(2), e1 = (z.start + 0.35).toFixed(2), h = (z.start + 1.25).toFixed(2), e2 = (z.start + 1.6).toFixed(2);
    expr = `if(between(time,${s},${e1}),1+${(z.scale-1).toFixed(3)}*(time-${s})/0.35,if(between(time,${e1},${h}),${z.scale},if(between(time,${h},${e2}),${z.scale}-${(z.scale-1).toFixed(3)}*(time-${h})/0.35,${expr})))`;
  }
  return expr;
}

async function renderAutoEdit({ inputPath, outputPath, words, duration, exportSize = '720p', tmpDir, captionStyle = 'lime-pop', customize = {} }) {
  const W = exportSize === '1080p' ? 1080 : 720, H = exportSize === '1080p' ? 1920 : 1280;
  const plan = await buildPlan(words, duration);
  const assPath = path.join(tmpDir, 'autoedit.ass');
  const limeCaptions = !captionStyle || captionStyle === 'lime-pop';
  fs.writeFileSync(assPath, buildAss(plan, W, H, duration, limeCaptions));
  let captionAssPath = null;
  if (!limeCaptions) {
    captionAssPath = path.join(tmpDir, 'autoedit-captions.ass');
    const { buildAssFile } = require('./captions');
    if (!buildAssFile(captionAssPath, { words }, 0, duration,
      { captionStyle, autoEdit: true, aspectRatio: '9:16',
        captionPosition: { x: 0.5, y: 0.71 }, ...customize })) captionAssPath = null;
  }
  // Decode SFX
  const sfxFiles = {};
  for (const name of [...new Set(plan.sfx.map((s) => s.name))]) {
    if (!SFX[name]) continue;
    const p = path.join(tmpDir, `sfx-${name}.mp3`);
    fs.writeFileSync(p, Buffer.from(SFX[name], 'base64')); sfxFiles[name] = p;
  }
  const { t } = plan; const u2 = W / 720;
  const grade = `eq=contrast=1.12:brightness=-0.055:saturation=1.08:gamma=0.94,curves=master='0/0 0.25/0.16 0.5/0.42 0.75/0.72 1/0.98',colorbalance=rs=-0.04:bs=0.05:rm=0.04:bm=-0.03:rh=0.02:bh=-0.02,vignette=angle=0.62:x0=w*0.42:y0=h*0.30:dither=1`;
  const glitch = `drawgrid=w=${Math.round(13*u2)}:h=ih:t=2:c=black@0.6:enable='between(t,${t.glitch.toFixed(2)},${(t.glitch+0.33).toFixed(2)})',eq=brightness=0.55:enable='between(t,${(t.glitch+0.1).toFixed(2)},${(t.glitch+0.22).toFixed(2)})'`;
  // Circle segment: fg circle-masked zoom over darkened bg
  const r = Math.round(W * 0.29), cx = W / 2, cy = Math.round(H * 0.405);
  const vf = [
    `[0:v]scale=${Math.round(W*1.5)}:${Math.round(H*1.5)}:force_original_aspect_ratio=increase,crop=${Math.round(W*1.5)}:${Math.round(H*1.5)},zoompan=z='${zoomExpr(plan, duration)}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=30,${grade},${glitch},split=2[base0][fg]`,
    `[base0]eq=brightness=-0.28:saturation=0.7:enable='between(t,${t.circleStart.toFixed(2)},${t.circleEnd.toFixed(2)})'[base]`,
    `[fg]crop=${r*2}:${r*2}:${Math.round(cx-r)}:${Math.round(cy-r)},format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lte(pow(X-${r},2)+pow(Y-${r},2),pow(${r},2)),255,0)':enable='between(t,${t.circleStart.toFixed(2)},${t.circleEnd.toFixed(2)})'[circ]`,
    `[base][circ]overlay=${Math.round(cx-r)}:${Math.round(cy-r)}:enable='between(t,${t.circleStart.toFixed(2)},${t.circleEnd.toFixed(2)})'[v1]`,
    `[v1]ass=${assPath.replace(/\\/g, '/').replace(/:/g, '\\:')}[v2]`,
    captionAssPath
      ? `[v2]ass=${captionAssPath.replace(/\\/g, '/').replace(/:/g, '\\:')}[vout]`
      : `[v2]null[vout]`,
  ];
  const inputs = ['-i', inputPath];
  const sfxInputs = Object.entries(sfxFiles);
  sfxInputs.forEach(([, p]) => inputs.push('-i', p));
  const aFilters = [`[0:a]loudnorm=I=-16:TP=-1.5:LRA=11,aresample=48000[voice]`];
  const mixLabels = ['[voice]'];
  plan.sfx.slice(0, 60).forEach((cue, i) => {
    const idx = sfxInputs.findIndex(([n]) => n === cue.name); if (idx < 0) return;
    const delay = Math.max(0, Math.round(cue.at * 1000));
    aFilters.push(`[${idx+1}:a]atrim=0:${cue.trim || 1.2},volume=${cue.vol},adelay=${delay}|${delay},aresample=48000[s${i}]`);
    mixLabels.push(`[s${i}]`);
  });
  aFilters.push(`${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=first:normalize=0,alimiter=limit=0.95[aout]`);
  const args = [...inputs, '-filter_complex', [...vf, ...aFilters].join(';'),
    '-map', '[vout]', '-map', '[aout]', '-t', String(duration),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', '-threads', '2', '-y', outputPath];
  await execFileAsync('ffmpeg', args, { timeout: 15 * 60 * 1000, maxBuffer: 32 * 1024 * 1024 });
  return plan;
}

module.exports = { buildPlan, buildAss, renderAutoEdit, LIME };
