// Auto Edit — multi-agent edit (Hook/Cut/Caption/Motion-SFX/QC agents decide
// JSON only; fixed FFmpeg+ASS presets draw). Captions always use the user's
// selected caption-studio style. Grade: crushed blacks, mild contrast, warm
// skin, inner vignette. Colours: white, lime #D8FF45, red #E5222B.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);
// Railway free tier is ~512MB RAM. Unbounded ffmpeg/x264 auto-threads
// (seen live: threads=40, lookahead_threads=10) OOM-kills the cut pass.
// Pin every encode to 1 thread, cap filter threads, and never surface the
// raw ffmpeg log to users.
const X264_LOW_MEM = 'threads=1:lookahead-threads=1:sliced-threads=0:rc-lookahead=10:ref=1';
async function runFfmpegLowMem(args, label) {
  try {
    return await execFileAsync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error',
      '-filter_threads', '1', '-filter_complex_threads', '1', ...args],
      { timeout: 15 * 60 * 1000, maxBuffer: 4 * 1024 * 1024 });
  } catch (err) {
    const tail = String(err.stderr || err.message || '').trim().split('\n').slice(-3).join(' ');
    console.error(`[auto-edit] ${label} failed signal=${err.signal || ''} code=${err.code ?? ''} ${tail.slice(0, 500)}`);
    throw new Error(`Auto Edit render failed at ${label}. Please retry — if it keeps failing, try a shorter video or 480p export.`);
  }
}
const SFX = require('./autoEditSfx');
const { cleanCut, llmJson, validatePlan } = require('./autoEditAgents');

const LIME = '#D8FF45';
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
  // --- Multi-agent planning: AI decides JSON, fixed presets draw. ---
  plan.shots = [{ start: 0, end: Math.min(D, 2.3), camera: 'open_pullback' }];
  phrases.forEach((p, i) => { if (i > 0 && p.start > 2.3) plan.shots.push({ start: p.start, end: Math.min(D, p.end + 0.4), camera: i % 3 === 0 ? 'push' : i % 3 === 1 ? 'punch' : 'drift' }); });
  plan.graphics = [
    { preset: 'text_behind', start: t.glitch, end: Math.min(D, t.circleStart), text: plan.giantWord },
    { preset: 'ring', start: t.circleStart, end: t.circleEnd, text: null },
    { preset: 'rec_frame', start: t.recStart, end: t.payoffStart, text: null },
    ...(pains.length ? [{ preset: 'alert_cards', start: pains[0].start, end: t.payoffStart, text: pains.map((x) => x.text).join('|') }] : []),
  ];
  plan.transitions = [{ type: 'blur_hit', at: t.glitch }];
  plan.agents = [{ agent: 'Hook agent', detail: `open_pullback + giant keyword "${plan.giantWord}"` },
    { agent: 'Caption keyword agent', detail: `${phrases.length} phrases, 1 keyword each` },
    { agent: 'Motion/SFX agent', detail: `${plan.shots.length} camera shots, ${plan.graphics.length} graphics, ${plan.sfx.length} SFX` }];
  const transcript = phrases.map((p, i) => `${i} [${p.start.toFixed(1)}-${p.end.toFixed(1)}s] ${p.words.map((w) => w.word).join(' ')}`).join('\n');
  const base = `You are one agent in a short-form video edit team. Return ONLY JSON. Never invent words. Video ${D.toFixed(1)}s. Phrases:\n${transcript}`;
  // Agent pool: Hook, Caption and Motion agents work AT THE SAME TIME, each
  // on its own provider/key lane (see autoEditAgents resolveAgentLanes).
  // Cut agent already ran deterministically; QC agent validates the merge.
  if (phrases.length > 2) {
    const [hookRes, captionRes, motionRes] = await Promise.all([
      llmJson(`${base}\nHOOK AGENT: pick the single strongest hook/giant keyword word actually spoken and when it lands. Schema: {"giantWord":"word","giantStart":3.4}`, { role: 'hook' }),
      llmJson(`${base}\nCAPTION AGENT: pick 1 keyword index per phrase, the word carrying the meaning. Schema: {"keywords":[keywordIndexPerPhrase]}`, { role: 'caption' }),
      llmJson(`${base}\nMOTION/SFX AGENT: camera shots, graphics, transitions. Every effect must match what is said; one main idea at a time; some sentences get captions and nothing else; text_behind/blinds_flash at most once; strike=negative claim, cursor="you/your", ring=pain point, tag=inner thought with ring, rec_frame=recording/camera talk, alert_cards=problems/questions.
Presets graphics: strike,text_behind,cursor,ring,tag,rec_frame,alert_cards. Camera: open_pullback(first only),punch,drift,push. Transitions: blur_hit,blinds_flash.
Schema: {"shots":[{"start":0,"end":2.3,"camera":"open_pullback"}],"graphics":[{"preset":"cursor","start":2.3,"end":3.4,"text":null}],"transitions":[{"type":"blur_hit","at":3.4}]}`, { role: 'motion' }),
    ]);
    const via = {};
    if (hookRes?.data?.giantWord) { plan.giantWord = String(hookRes.data.giantWord).replace(/[.!?,]+$/, '').slice(0, 30);
      if (Number.isFinite(hookRes.data.giantStart)) plan.giantStart = Math.min(D, Math.max(0, hookRes.data.giantStart));
      via['Hook agent'] = hookRes.via; }
    if (Array.isArray(captionRes?.data?.keywords)) { captionRes.data.keywords.forEach((k, i) => { if (phrases[i] && Number.isInteger(k) && phrases[i].words[k]) phrases[i].keyword = k; }); via['Caption keyword agent'] = captionRes.via; }
    if (motionRes?.data) { const d = motionRes.data;
      if (Array.isArray(d.shots) && d.shots.length) plan.shots = d.shots;
      if (Array.isArray(d.graphics)) plan.graphics = d.graphics;
      if (Array.isArray(d.transitions)) plan.transitions = d.transitions;
      via['Motion/SFX agent'] = motionRes.via; }
    const behind = plan.graphics.find((g) => g.preset === 'text_behind');
    if (behind && !behind.text) behind.text = plan.giantWord;
    plan.agents = plan.agents.map((a) => via[a.agent] ? { ...a, detail: `${a.detail} (planned by ${via[a.agent]}, parallel agent pool)` } : a);
  }
  const fixes = validatePlan(plan, D);
  plan.agents.push({ agent: 'QC agent', detail: fixes.length ? `fixed: ${fixes.join('; ')}` : 'plan valid — no overlaps, timings inside clip' });
  return plan;
}

function buildAss(plan, W, H, duration) {
  const u = W / 720; // unit scale from measured 720-wide reference
  const giantSize = Math.round(Math.min(165, 720 * 0.92 / Math.max(4, (plan.giantWord || '').length * 0.60)) * u);
  const head = `[Script Info]\nScriptType: v4.00+\nPlayResX: ${W}\nPlayResY: ${H}\nWrapStyle: 2\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: AE,Archivo Black,48,${hexToAss('#FFFFFF')},${hexToAss('#FFFFFF')},${hexToAss('#000000')},${hexToAss('#000000', 128)},-1,0,0,0,100,100,0,0,1,0,1,7,0,0,0,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`;
  const ev = [];
  const pop = (ms) => `\\fscx55\\fscy55\\alpha&H40&\\t(0,${ms},0.45,\\fscx108\\fscy108\\alpha&H00&)\\t(${ms},${ms + 90},0.7,\\fscx100\\fscy100)`;
  const { t } = plan; const u2 = W / 720;
  const ringG = (plan.graphics || []).find((g) => g.preset === 'ring');
  const ringT = ringG ? [ringG.start, ringG.end] : [0, 0];
  // Giant word at glitch (top, huge lime, behind-head look = top layer text)
  const gfx = (name) => (plan.graphics || []).find((g) => g.preset === name);
  const behind = gfx('text_behind');
  if (behind && (behind.text || plan.giantWord)) ev.push(`Dialogue: 1,${fmt(behind.start)},${fmt(behind.end)},AE,,0,0,0,,{\\an8\\pos(${Math.round(W/2)},${Math.round(H*0.16)})\\fs${giantSize}\\1c${hexToAss(LIME)}\\bord${Math.round(3*u)}\\3c${hexToAss(LIME,100)}\\blur0${pop(180)}}${esc(behind.text || plan.giantWord)}`);
  // Circle outline
  const cx = W / 2, cy = H * 0.405, r = W * 0.29, k = 0.5523 * r;
  const circle = `m 0 ${r} b 0 ${r-k} ${r-k} 0 ${r} 0 b ${r+k} 0 ${2*r} ${r-k} ${2*r} ${r} b ${2*r} ${r+k} ${r+k} ${2*r} ${r} ${2*r} b ${r-k} ${2*r} 0 ${r+k} 0 ${r}`;
  const ring = gfx('ring'); if (ring) ev.push(`Dialogue: 3,${fmt(ring.start)},${fmt(ring.end)},AE,,0,0,0,,{\\an7\\pos(${Math.round(cx-r)},${Math.round(cy-r)})\\p1\\bord${Math.max(2,Math.round(3*u))}\\3c${hexToAss('#FFE9C4')}\\1a&HFF&\\shad0}${circle}{\\p0}`);
  // REC corners + label
  const ix = W * 0.069, iy = H * 0.068, L = W * 0.076;
  const bw2 = Math.max(2, Math.round(2*u));
  const fw = Math.round(W - 2 * ix), fh = Math.round(H * 0.86 - iy); // inset frame size
  const rect = (x,y,w,h) => `m ${Math.round(x)} ${Math.round(y)} l ${Math.round(x+w)} ${Math.round(y)} l ${Math.round(x+w)} ${Math.round(y+h)} l ${Math.round(x)} ${Math.round(y+h)}`;
  const corners = [rect(0,0,L,bw2),rect(0,0,bw2,L),rect(fw-L,0,L,bw2),rect(fw-bw2,0,bw2,L),
    rect(0,fh-bw2,L,bw2),rect(0,fh-L,bw2,L),rect(fw-L,fh-bw2,L,bw2),rect(fw-bw2,fh-L,bw2,L)].join(' ');
  const rec = gfx('rec_frame'); if (rec) ev.push(`Dialogue: 3,${fmt(rec.start)},${fmt(rec.end)},AE,,0,0,0,,{\\an7\\pos(${Math.round(ix)},${Math.round(iy)})\\p1\\bord${Math.max(2,Math.round(3*u))}\\3c${hexToAss('#FFFFFF',40)}\\1a&HFF&\\shad0}${corners}{\\p0}`);
  if (rec) ev.push(`Dialogue: 3,${fmt(rec.start)},${fmt(rec.end)},AE,,0,0,0,,{\\an7\\pos(${Math.round(ix + 8*u)},${Math.round(iy + L + 12*u)})\\fs${Math.round(20*u)}\\1c${hexToAss('#FFFFFF')}\\bord0\\shad0}{\\1c${hexToAss('#FF2A2A')}}●{\\r} REC`);
  // Red warning bars stacking
  const alerts = gfx('alert_cards');
  (alerts ? plan.pains : []).forEach((pain, i) => {
    const bw = W * 0.644, bh = H * 0.070, bx = (W - bw) / 2, by = H * (0.63 + i * 0.085);
    const end = t.payoffStart;
    ev.push(`Dialogue: 3,${fmt(pain.start)},${fmt(end)},AE,,0,0,0,,{\\an7\\pos(${Math.round(bx)},${Math.round(by)})\\p1\\bord0\\1c${hexToAss('#3E030D',10)}\\shad0\\fad(120,0)}m 0 0 l ${Math.round(bw)} 0 l ${Math.round(bw)} ${Math.round(bh)} l 0 ${Math.round(bh)}{\\p0}`);
    const icon = i === 0 ? '⚠' : '✕';
    ev.push(`Dialogue: 4,${fmt(pain.start)},${fmt(end)},AE,,0,0,0,,{\\an4\\pos(${Math.round(bx + 18*u)},${Math.round(by + bh/2)})\\fs${Math.round(Math.min(42, (bw / Math.max(8, pain.text.length)) / 0.62) * u)}\\1c${hexToAss('#FFFFFF')}\\bord0\\shad0\\fad(120,0)}${icon}  ${esc(pain.text)}`);
  });
  const strike = gfx('strike');
  if (strike) { const y = H * 0.66, x1 = W * 0.14, x2 = W * 0.86;
    ev.push(`Dialogue: 4,${fmt(strike.start)},${fmt(strike.end)},AE,,0,0,0,,{\\an7\\pos(${Math.round(x1)},${Math.round(y)})\\p1\\bord0\\1c${hexToAss('#E5222B')}\\shad0\\clip(${Math.round(x1)},0,${Math.round(x1)},${H})\\t(0,250,\\clip(${Math.round(x1)},0,${Math.round(x2)},${H}))}m 0 0 l ${Math.round(x2-x1)} 0 l ${Math.round(x2-x1)} ${Math.max(4,Math.round(7*u))} l 0 ${Math.max(4,Math.round(7*u))}{\\p0}`); }
  const cursor = gfx('cursor');
  if (cursor) ev.push(`Dialogue: 4,${fmt(cursor.start)},${fmt(cursor.end)},AE,,0,0,0,,{\\an5\\move(${Math.round(W*0.2)},${Math.round(H*0.95)},${Math.round(W*0.72)},${Math.round(H*0.6)},0,600)\\fs${Math.round(64*u)}\\1c${hexToAss(LIME)}\\bord${Math.round(2*u)}\\3c${hexToAss('#000000')}\\shad0}➤`);
  const tag = gfx('tag');
  if (tag && tag.text) ev.push(`Dialogue: 4,${fmt(tag.start)},${fmt(tag.end)},AE,,0,0,0,,{\\an5\\pos(${Math.round(W/2)},${Math.round(H*0.62)})\\fs${Math.round(30*u)}\\1c${hexToAss('#FFFFFF')}\\3c${hexToAss('#E5222B')}\\bord${Math.round(10*u)}\\shad0${pop(150)}}${esc(tag.text)}`);
  return head + ev.join('\n') + '\n';
}

function zoomExpr(plan, duration) {
  let expr = '1';
  const shots = (plan.shots && plan.shots.length ? plan.shots : plan.zooms.map((z) => ({ start: z.start, end: z.start + 1.6, camera: 'push' }))).slice(0, 30);
  for (const sh of [...shots].reverse()) {
    const s = sh.start.toFixed(2), e = Math.min(duration, sh.end).toFixed(2);
    let z = '1';
    if (sh.camera === 'open_pullback') z = `1.30-0.30*min(1,(time-${s})/0.8)`;
    else if (sh.camera === 'punch') z = '1.15';
    else if (sh.camera === 'drift') z = `1+0.05*(time-${s})/max(0.1,${e}-${s})`;
    else if (sh.camera === 'push') z = `1+0.18*min(1,(time-${s})/0.5)`;
    expr = `if(between(time,${s},${e}),${z},${expr})`;
  }
  return expr;
}

async function renderAutoEdit({ inputPath, outputPath, words, duration, exportSize = '720p', tmpDir, captionStyle = 'Blueberry', customize = {}, onAgents = null, motionGraphics = true }) {
  const sizeClass = String(exportSize || '720p').toLowerCase().replace(/p$/, '');
  const dims = { '1080': [1080, 1920], '720': [720, 1280], '480': [480, 854], '360': [360, 640] }[sizeClass] || [720, 1280];
  const W = dims[0], H = dims[1];
  // Cut agent: clean-cut silences/fillers/repeats first, remap word timings.
  const cut = cleanCut(words, duration);
  let srcPath = inputPath;
  if (cut.segments.length > 1 || cut.newDuration < duration - 0.05) {
    const cutPath = path.join(tmpDir, 'cut.mp4');
    const parts = [], labels = [];
    cut.segments.forEach((seg, i) => {
      parts.push(`[0:v]trim=${seg.start}:${seg.end},setpts=PTS-STARTPTS[v${i}]`);
      parts.push(`[0:a]atrim=${seg.start}:${seg.end},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.015,afade=t=out:st=${Math.max(0, seg.end - seg.start - 0.015).toFixed(3)}:d=0.015[a${i}]`);
      labels.push(`[v${i}][a${i}]`);
    });
    // Downscale + 30fps in the cut pass: intermediate only, final pass
    // re-encodes anyway. 60fps/crf18/full-size doubled memory for nothing.
    parts.push(`${labels.join('')}concat=n=${cut.segments.length}:v=1:a=1[vc][aout]`);
    parts.push(`[vc]fps=30,scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1[vout]`);
    const cutArgs = (preset, crf) => ['-i', inputPath, '-filter_complex', parts.join(';'),
      '-map', '[vout]', '-map', '[aout]', '-c:v', 'libx264', '-preset', preset, '-crf', String(crf),
      '-x264-params', X264_LOW_MEM, '-threads', '1', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k', '-y', cutPath];
    try {
      await runFfmpegLowMem(cutArgs('superfast', 20), 'clean-cut');
      srcPath = cutPath; words = cut.words; duration = cut.newDuration;
    } catch {
      try {
        await runFfmpegLowMem(cutArgs('ultrafast', 23), 'clean-cut retry');
        srcPath = cutPath; words = cut.words; duration = cut.newDuration;
      } catch {
        // Never fail the whole edit because silence-cutting ran out of
        // memory: fall back to the original video/timings.
        console.error('[auto-edit] clean-cut failed twice — rendering original without silence cuts');
      }
    }
  }
  const plan = await buildPlan(words, duration);
  if (!motionGraphics) { plan.graphics = []; plan.transitions = []; plan.sfx = [];
    const mi = plan.agents.findIndex((a) => a.agent === 'Motion/SFX agent');
    const off = { agent: 'Motion/SFX agent', detail: 'motion graphics OFF — clean cuts, captions, camera only' };
    if (mi >= 0) plan.agents[mi] = off; else plan.agents.push(off); }
  plan.agents.splice(1, 0, { agent: 'Cut agent', detail: `removed ${cut.removedSilence}s silence, ${cut.removedFillers} fillers, ${cut.removedRepeats} repeats` });
  plan.cut = { removedSilence: cut.removedSilence, removedFillers: cut.removedFillers, newDuration: duration };
  if (onAgents) { try { await onAgents(plan.agents); } catch {} }
  const assPath = path.join(tmpDir, 'autoedit.ass');
  fs.writeFileSync(assPath, buildAss(plan, W, H, duration));
  // Captions: user's selected caption-studio style only.
  let captionAssPath = path.join(tmpDir, 'autoedit-captions.ass');
  const { buildAssFile } = require('./captions');
  if (!buildAssFile(captionAssPath, { words }, 0, duration,
    { captionStyle, autoEdit: true, aspectRatio: '9:16',
      captionPosition: { x: 0.5, y: 0.71 }, ...customize })) {
    // Auto Edit captions are the product: fail clearly, never ship uncaptioned.
    throw new Error('Captions are on but no caption events could be built from the transcript. Retry with clear speech.');
  }
  // Decode SFX
  const sfxFiles = {};
  for (const name of [...new Set(plan.sfx.map((s) => s.name))]) {
    if (!SFX[name]) continue;
    const p = path.join(tmpDir, `sfx-${name}.mp3`);
    fs.writeFileSync(p, Buffer.from(SFX[name], 'base64')); sfxFiles[name] = p;
  }
  const { t } = plan; const u2 = W / 720;
  const ringG = (plan.graphics || []).find((g) => g.preset === 'ring');
  const ringT = ringG ? [ringG.start, ringG.end] : [0, 0];
  const grade = `eq=contrast=1.12:brightness=-0.055:saturation=1.08:gamma=0.94,curves=master='0/0 0.25/0.16 0.5/0.42 0.75/0.72 1/0.98',colorbalance=rs=-0.04:bs=0.05:rm=0.04:bm=-0.03:rh=0.02:bh=-0.02,vignette=angle=0.62:x0=w*0.42:y0=h*0.30:dither=1`;
  const fx = (plan.transitions || []).map((tr) => tr.type === 'blur_hit'
    ? `boxblur=luma_radius=10:luma_power=2:enable='between(t,${tr.at.toFixed(2)},${(tr.at + 0.25).toFixed(2)})'`
    : `drawgrid=w=${Math.round(13*u2)}:h=ih:t=2:c=white@0.85:enable='between(t,${tr.at.toFixed(2)},${(tr.at + 0.35).toFixed(2)})',eq=brightness=0.55:enable='between(t,${(tr.at + 0.1).toFixed(2)},${(tr.at + 0.22).toFixed(2)})'`).join(',');
  // Motion graphics OFF means no glitch/grid/flash either — never fall
  // back to a grid effect the user just turned off.
  const glitch = fx || (motionGraphics
    ? `drawgrid=w=${Math.round(13*u2)}:h=ih:t=2:c=black@0.6:enable='between(t,${t.glitch.toFixed(2)},${(t.glitch+0.33).toFixed(2)})',eq=brightness=0.55:enable='between(t,${(t.glitch+0.1).toFixed(2)},${(t.glitch+0.22).toFixed(2)})'`
    : 'null');
  // Circle segment: fg circle-masked zoom over darkened bg
  const r = Math.round(W * 0.29), cx = W / 2, cy = Math.round(H * 0.405);
  const vf = [
    `[0:v]scale=${Math.round(W*1.5)}:${Math.round(H*1.5)}:force_original_aspect_ratio=increase,crop=${Math.round(W*1.5)}:${Math.round(H*1.5)},zoompan=z='${zoomExpr(plan, duration)}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=30,${grade},${glitch},split=2[base0][fg]`,
    `[base0]eq=brightness=-0.28:saturation=0.7:enable='between(t,${ringT[0].toFixed(2)},${ringT[1].toFixed(2)})'[base]`,
    `[fg]crop=${r*2}:${r*2}:${Math.round(cx-r)}:${Math.round(cy-r)},format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lte(pow(X-${r},2)+pow(Y-${r},2),pow(${r},2)),255,0)':enable='between(t,${ringT[0].toFixed(2)},${ringT[1].toFixed(2)})'[circ]`,
    `[base][circ]overlay=${Math.round(cx-r)}:${Math.round(cy-r)}:enable='between(t,${ringT[0].toFixed(2)},${ringT[1].toFixed(2)})'[v1]`,
    `[v1]ass=${assPath.replace(/\\/g, '/').replace(/:/g, '\\:')}[v2]`,
    captionAssPath
      ? `[v2]ass=${captionAssPath.replace(/\\/g, '/').replace(/:/g, '\\:')}[vout]`
      : `[v2]null[vout]`,
  ];
  const inputs = ['-i', srcPath];
  const sfxInputs = Object.entries(sfxFiles);
  sfxInputs.forEach(([, p]) => inputs.push('-i', p));
  const aFilters = [`[0:a]highpass=f=80,loudnorm=I=-15:TP=-1:LRA=11,aresample=48000[voice]`];
  const mixLabels = ['[voice]'];
  plan.sfx.slice(0, 60).forEach((cue, i) => {
    const idx = sfxInputs.findIndex(([n]) => n === cue.name); if (idx < 0) return;
    const delay = Math.max(0, Math.round(cue.at * 1000));
    aFilters.push(`[${idx+1}:a]atrim=0:${cue.trim || 1.2},volume=${cue.vol},adelay=${delay}|${delay},aresample=48000[s${i}]`);
    mixLabels.push(`[s${i}]`);
  });
  aFilters.push(`${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=first:normalize=0,alimiter=limit=0.95[aout]`);
  const finalArgs = (preset, crf) => [...inputs, '-filter_complex', [...vf, ...aFilters].join(';'),
    '-map', '[vout]', '-map', '[aout]', '-t', String(duration),
    '-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-pix_fmt', 'yuv420p',
    '-x264-params', X264_LOW_MEM,
    '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', '-threads', '1', '-y', outputPath];
  try {
    await runFfmpegLowMem(finalArgs('superfast', 21), 'final render');
  } catch {
    await runFfmpegLowMem(finalArgs('ultrafast', 23), 'final render retry');
  }
  return plan;
}

module.exports = { buildPlan, buildAss, renderAutoEdit, LIME };
