// Auto Edit multi-agent planner. The AI only decides (JSON); fixed FFmpeg/ASS
// presets draw. Agents: Hook, Cut/silence, Caption keyword, Motion/SFX, QC.
// Free LLM pool Groq + Gemini + OpenRouter + Xkiro free models, in parallel; every agent has a
// deterministic rules fallback so a dead provider never breaks the edit ($0).
const FILLERS = new Set(['um', 'uh', 'erm', 'hmm', 'uhm', 'mm', 'mhm']);
const cleanWord = (w) => String(w || '').toLowerCase().replace(/[^a-z0-9']/g, '');

/** Cut agent: remove silences >0.35s, filler words, immediate repeated words.
 *  Keeps 0.06s before / 0.10s after speech. Returns keep-segments + remapped
 *  words on the new timeline. */
function cleanCut(words, duration) {
  const kept = [];
  let removedFillers = 0, removedRepeats = 0;
  for (const w of words) {
    const c = cleanWord(w.word);
    if (FILLERS.has(c)) { removedFillers++; continue; }
    const prev = kept[kept.length - 1];
    if (prev && cleanWord(prev.word) === c && c && w.start - prev.end < 0.5) { removedRepeats++; continue; }
    kept.push({ ...w });
  }
  const segments = [];
  for (const w of kept) {
    const s = Math.max(0, w.start - 0.06), e = Math.min(duration, w.end + 0.10);
    const last = segments[segments.length - 1];
    // Merge when the silence between words is <=0.35s (keep natural pauses).
    if (last && s - last.end <= 0.35) last.end = Math.max(last.end, e);
    else segments.push({ start: s, end: e });
  }
  if (!segments.length) return { segments: [{ start: 0, end: duration }], words: kept, newDuration: duration, removedSilence: 0, removedFillers, removedRepeats };
  let offset = 0; const map = [];
  for (const seg of segments) { map.push({ ...seg, offset }); offset += seg.end - seg.start; }
  const remap = (t) => {
    for (const m of map) if (t >= m.start - 0.001 && t <= m.end + 0.001) return m.offset + Math.min(Math.max(t, m.start), m.end) - m.start;
    let best = map[0]; for (const m of map) if (m.start <= t) best = m;
    return best.offset + (best.end - best.start);
  };
  const newWords = kept.map((w) => ({ ...w, start: +remap(w.start).toFixed(3), end: Math.max(+remap(w.start).toFixed(3) + 0.05, +remap(w.end).toFixed(3)) }));
  return { segments, words: newWords, newDuration: +offset.toFixed(3),
    removedSilence: +(duration - offset).toFixed(2), removedFillers, removedRepeats };
}

// --- Agent pool: every agent works at the SAME time on its own lane. ---
// NOT rotation: each role gets its own provider/key(s); independent agents
// run in parallel (Promise.all in buildPlan) and their plans are merged,
// then the QC agent validates. Add keys per agent via env lists, e.g.
//   AUTOEDIT_HOOK_API_KEYS=groq:key1,gemini:key2
//   AUTOEDIT_MOTION_PROVIDER=openrouter
//   AUTOEDIT_MOTION_API_KEYS=key1,key2
// Roles: HOOK, CUT, CAPTION, MOTION, QC. Entries may be "provider:key" or a
// bare key (provider from AUTOEDIT_<ROLE>_PROVIDER, default groq). If a role
// has several keys they all fire in parallel and the first good JSON wins.
// No role keys -> fallback to the existing shared GROQ/GEMINI/OPENROUTER keys,
// also raced in parallel. Key values are never logged or returned.
const AGENT_ROLES = ['hook', 'cut', 'caption', 'motion', 'qc'];
const PROVIDERS = ['groq', 'gemini', 'openrouter', 'xkiro'];

function parseKeyList(raw, defaultProvider) {
  return String(raw || '').split(',').map((x) => x.trim()).filter(Boolean).map((entry) => {
    const i = entry.indexOf(':');
    if (i > 0 && PROVIDERS.includes(entry.slice(0, i).toLowerCase()))
      return { provider: entry.slice(0, i).toLowerCase(), key: entry.slice(i + 1).trim() };
    return { provider: PROVIDERS.includes(defaultProvider) ? defaultProvider : 'groq', key: entry };
  }).filter((l) => l.key);
}

/** Lanes (provider+key) assigned to one agent role. */
function resolveAgentLanes(role, env = process.env) {
  const R = String(role || '').toUpperCase();
  const own = parseKeyList(env[`AUTOEDIT_${R}_API_KEYS`] || env[`AUTOEDIT_${R}_API_KEY`],
    String(env[`AUTOEDIT_${R}_PROVIDER`] || '').toLowerCase());
  if (own.length) return { lanes: own, source: 'agent keys' };
  const shared = [];
  if (env.GROQ_API_KEY) shared.push({ provider: 'groq', key: env.GROQ_API_KEY });
  if (env.GEMINI_API_KEY) shared.push({ provider: 'gemini', key: env.GEMINI_API_KEY });
  if (env.OPENROUTER_API_KEY) shared.push({ provider: 'openrouter', key: env.OPENROUTER_API_KEY });
  // One Xkiro lane per agent role (hook/caption/motion/qc spread across
  // XKIRO_API_KEY / _2 quotas) — not every key on every agent.
  const lane = require('./xkiro').xkiroLane(role, env);
  if (lane) shared.push({ provider: 'xkiro', key: lane.key });
  return { lanes: shared, source: 'shared keys' };
}

/** Health-safe summary: providers + key COUNTS only, never values. */
function agentPoolSummary(env = process.env) {
  const out = {};
  for (const role of AGENT_ROLES) {
    const { lanes, source } = resolveAgentLanes(role, env);
    out[role] = { providers: [...new Set(lanes.map((l) => l.provider))], keys: lanes.length, source };
  }
  return out;
}

async function callProvider(provider, key, prompt, timeoutMs, role = 'motion') {
  const parse = (txt) => { const m = String(txt || '').match(/\{[\s\S]*\}/); return m ? JSON.parse(m[0]) : null; };
  const race = (p) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), timeoutMs))]);
  if (provider === 'groq') {
    const Groq = require('groq-sdk');
    const r = await race(new Groq({ apiKey: key }).chat.completions.create({ model: 'llama-3.1-8b-instant',
      temperature: 0, response_format: { type: 'json_object' }, messages: [{ role: 'user', content: prompt }] }));
    return parse(r.choices[0].message.content);
  }
  if (provider === 'gemini') {
    const { GoogleGenerativeAI } = require('@google/generative-ai');
    const model = new GoogleGenerativeAI(key).getGenerativeModel({ model: 'gemini-1.5-flash' });
    const r = await race(model.generateContent(prompt));
    return parse(r.response.text());
  }
  if (provider === 'xkiro') {
    const { xkiroChat, jobModels } = require('./xkiro');
    // This agent's own assigned model; fallback model only if it fails.
    const { primary, fallback } = jobModels(role);
    for (const model of [...primary, ...fallback]) {
      try { const out = parse(await xkiroChat(key, model, [{ role: 'user', content: prompt }], timeoutMs));
        if (out) return out; } catch {}
    }
    return null;
  }
  const { openRouterChat } = require('./openrouter');
  for (const model of ['deepseek/deepseek-chat:free', 'moonshotai/kimi-k2:free']) {
    try { const out = parse(await openRouterChat(key, model, [{ role: 'user', content: prompt }], timeoutMs)); if (out) return out; } catch {}
  }
  return null;
}

/** One agent's LLM call: all of its assigned keys fire in parallel. */
async function llmJson(prompt, { role = 'motion', timeoutMs = 9000, env = process.env, call = callProvider } = {}) {
  const { lanes } = resolveAgentLanes(role, env);
  if (!lanes.length) return null;
  try {
    return await Promise.any(lanes.map(async (lane) => {
      const data = await call(lane.provider, lane.key, prompt, timeoutMs, role);
      if (!data) throw new Error('no json');
      return { data, via: lane.provider[0].toUpperCase() + lane.provider.slice(1), role };
    }));
  } catch { return null; }
}

const GRAPHIC_PRESETS = ['strike', 'text_behind', 'cursor', 'ring', 'tag', 'rec_frame', 'alert_cards'];
const CAMERAS = ['open_pullback', 'punch', 'drift', 'push'];
const TRANSITIONS = ['hard_cut', 'blur_hit', 'blinds_flash'];

/** QC agent (plain code): validate/repair the merged plan. */
function validatePlan(plan, duration) {
  const fixes = [];
  const clampT = (t) => Math.min(Math.max(0, +t || 0), duration);
  plan.shots = (plan.shots || []).filter((s) => CAMERAS.includes(s.camera))
    .map((s) => ({ start: clampT(s.start), end: clampT(s.end), camera: s.camera }))
    .filter((s) => s.end > s.start).sort((a, b) => a.start - b.start);
  if (!plan.shots.length) { plan.shots = [{ start: 0, end: Math.min(duration, 2.3), camera: 'open_pullback' }]; fixes.push('shots reset'); }
  plan.shots[0].camera = 'open_pullback'; plan.shots[0].start = 0;
  let graphics = (plan.graphics || []).filter((g) => GRAPHIC_PRESETS.includes(g.preset))
    .map((g) => ({ preset: g.preset, start: clampT(g.start), end: clampT(g.end), text: g.text ? String(g.text).slice(0, 60) : null }))
    .filter((g) => g.end - g.start >= 0.8).sort((a, b) => a.start - b.start);
  // text_behind at most once; no two graphics at once except ring+tag.
  let seenBehind = false; const keptG = [];
  for (const g of graphics) {
    if (g.preset === 'text_behind') { if (seenBehind) { fixes.push('extra text_behind dropped'); continue; } seenBehind = true; }
    const clash = keptG.some((k) => g.start < k.end && k.start < g.end &&
      !([k.preset, g.preset].sort().join('+') === 'ring+tag'));
    if (clash) { fixes.push(`${g.preset} overlap dropped`); continue; }
    keptG.push(g);
  }
  plan.graphics = keptG;
  let lastFx = -99, blinds = 0;
  plan.transitions = (plan.transitions || []).filter((t) => TRANSITIONS.includes(t.type) && t.type !== 'hard_cut')
    .map((t) => ({ type: t.type, at: clampT(t.at) })).sort((a, b) => a.at - b.at)
    .filter((t) => { if (t.at - lastFx < 4) { fixes.push('transition too close dropped'); return false; }
      if (t.type === 'blinds_flash' && ++blinds > 1) { fixes.push('extra blinds_flash dropped'); return false; }
      lastFx = t.at; return true; });
  // SFX: min 0.7s between sounds.
  let lastSfx = -99;
  plan.sfx = (plan.sfx || []).filter((s) => s && s.name && Number.isFinite(s.at))
    .sort((a, b) => a.at - b.at)
    .filter((s) => { if (s.at - lastSfx < 0.7) return false; lastSfx = s.at; return s.at >= 0 && s.at <= duration; });
  return fixes;
}

module.exports = { cleanCut, llmJson, validatePlan, resolveAgentLanes, agentPoolSummary, AGENT_ROLES, GRAPHIC_PRESETS, CAMERAS, TRANSITIONS };
