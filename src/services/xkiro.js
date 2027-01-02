// Xkiro free models (OpenAI-compatible) — best model per job, in parallel.
// Base https://api.xkiro.com/v1 (docs.xkiro.com, verified 2026-12-31).
// Ahmad's account: ~31M free-model tokens (30M bonus + daily allowance);
// daily free allowance is SHARED by ALL Snipply users on this one key,
// not per user. Wallet $0: only $0 models are ever called here, so a
// drained allowance fails (402/429) and Groq/Gemini fallbacks take over —
// it can never spend money. Key values are never logged or returned.
//
// Model assignment (primary models race in parallel, first valid wins —
// NOT rotation; fallbacks run only if every primary fails/expired):
//   clipping       GPT-6.1 Terra:free + Qwen3.8 Max:free (strongest reasoning)
//   hook           GPT-6 Luna:free (fast, punchy)      caption  Qwen3.7 Flash
//   motion         Qwen3.8 Max Preview (structured)     qc       Cohere Command A Reasoning
//   translate      Cohere Command A Translate           hinglish Qwen3.7 Plus
//   thumbnailPrompt SenseNova 6.8 Flash-Lite (fast prompt tidy)
//   title          GPT-5.6 Luna:free (hook/headline text)
//   image          SenseNova U1.5 Lite — 20 free/day per ACCOUNT (shared),
//                  only when the user has no Cloudflare BYOK key
//   tts            xkiro-voice (chars count to free tokens); VIP is
//                  non-commercial preview only, so it is NOT used for users
// Promo models carry maintenance_until (GPT-6.x/Luna Jan 3, Cohere Jan 5);
// expired primaries are skipped automatically, fallbacks are permanent free.
const XKIRO_BASE = process.env.XKIRO_BASE_URL || 'https://api.xkiro.com/v1';
const XKIRO_MODEL = () => process.env.XKIRO_MODEL || 'qwen/qwen3.7-flash:free';

const EXP = { jan3: '2027-01-03T09:14:15Z', jan5: '2027-01-05T13:47:38Z' };
const JOB_MODELS = {
  clipping: { primary: ['openai/gpt-6.1-terra:free', 'qwen/qwen3.8-max:free'],
    fallback: ['openai/gpt-5.6-terra:free', 'qwen/qwen3.7-max:free'] },
  hook: { primary: ['openai/gpt-6-luna:free'], fallback: ['qwen/qwen3.7-flash:free'] },
  caption: { primary: ['qwen/qwen3.7-flash:free'], fallback: ['sensenova/sensenova-6.8-flash-lite'] },
  motion: { primary: ['qwen/qwen3.8-max-preview:free'], fallback: ['qwen/qwen3.6-35b-a3b:free'] },
  qc: { primary: ['cohere/command-a-reasoning'], fallback: ['qwen/qwen3.7-plus:free'] },
  cut: { primary: ['qwen/qwen3.6-27b:free'], fallback: ['qwen/qwen3.7-flash:free'] },
  translate: { primary: ['cohere/command-a-translate'], fallback: ['qwen/qwen3.5-plus:free'] },
  hinglish: { primary: ['qwen/qwen3.7-plus:free'], fallback: ['qwen/qwen3.5-plus:free'] },
  thumbnailPrompt: { primary: ['sensenova/sensenova-6.8-flash-lite'], fallback: ['qwen/qwen3-vl-plus:free'] },
  title: { primary: ['openai/gpt-5.6-luna:free'], fallback: ['qwen/qwen3.7-flash:free'] },
  // Ahmad's model-routing list (2027-01-02) — existing free models only.
  clipTitle: { primary: ['qwen/qwen3.7-flash:free'], fallback: ['sensenova/sensenova-6.8-flash-lite'] },
  viralHook: { primary: ['openai/gpt-6-luna:free'], fallback: ['qwen/qwen3.7-flash:free'] },
  socialCaption: { primary: ['qwen/qwen3.7-flash:free'], fallback: ['sensenova/sensenova-6.8-flash-lite'] },
  hashtags: { primary: ['sensenova/sensenova-6.8-flash-lite'], fallback: ['qwen/qwen3.7-flash:free'] },
  descriptions: { primary: ['qwen/qwen3.7-flash:free'], fallback: ['sensenova/sensenova-6.8-flash-lite'] },
  categorization: { primary: ['sensenova/sensenova-6.8-flash-lite'], fallback: ['qwen/qwen3.7-flash:free'] },
  summarization: { primary: ['qwen/qwen3.7-flash:free'], fallback: ['sensenova/sensenova-6.8-flash-lite'] },
  timestamp: { primary: ['openai/gpt-6.1-terra:free', 'qwen/qwen3.8-max:free'],
    fallback: ['openai/gpt-5.6-terra:free', 'qwen/qwen3.7-max:free'] },
  videoUnderstanding: { primary: ['qwen/qwen3-vl-plus:free'], fallback: ['qwen/qwen3.7-plus:free'] },
  subtitleCorrection: { primary: ['qwen/qwen3.7-plus:free'], fallback: ['qwen/qwen3.5-plus:free'] },
  chatbot: { primary: ['qwen/qwen3.7-flash:free'], fallback: ['sensenova/sensenova-6.8-flash-lite'] },
  moderation: { primary: ['sensenova/sensenova-6.8-flash-lite'], fallback: ['qwen/qwen3.7-flash:free'] },
  thumbnailText: { primary: ['openai/gpt-5.6-luna:free'], fallback: ['qwen/qwen3.7-flash:free'] },
};
const MODEL_EXPIRY = {
  'openai/gpt-6.1-terra:free': EXP.jan3, 'openai/gpt-6-luna:free': EXP.jan3,
  'openai/gpt-5.6-luna:free': EXP.jan3,
  'cohere/command-a-reasoning': EXP.jan5, 'cohere/command-a-translate': EXP.jan5,
};
const IMAGE_MODEL = 'sensenova/sensenova-u1.5-lite';
const TTS_MODEL = 'xkiro-voice';

function jobModels(job, now = new Date()) {
  const spec = JOB_MODELS[job] || JOB_MODELS.caption;
  const alive = (m) => !MODEL_EXPIRY[m] || new Date(MODEL_EXPIRY[m]) > now;
  const primary = spec.primary.filter(alive);
  const fallback = spec.fallback.filter(alive);
  return primary.length ? { primary, fallback } : { primary: fallback.slice(0, 1), fallback: fallback.slice(1) };
}
function xkiroSummary(env = process.env) {
  const jobs = {};
  for (const job of Object.keys(JOB_MODELS)) jobs[job] = jobModels(job).primary;
  return { keys: xkiroKeys(env).length, jobs, image: IMAGE_MODEL, tts: TTS_MODEL,
    limits: 'shared by all Snipply users on one key; image 20 free/day/account' };
}
function xkiroKeys(env = process.env) {
  // XKIRO_API_KEY + FREE_LLM_API_KEY (Ahmad's name for the 2nd key, lane 2,
  // same as XKIRO_API_KEY_2) + XKIRO_API_KEY_2.._5 + comma list XKIRO_API_KEYS.
  // If FREE_LLM_API_KEY and XKIRO_API_KEY_2 hold the same value it dedupes
  // to one lane; different values both work as separate lanes.
  // Ahmad's 2nd key carries its own large per-model quotas (~477M total
  // across Gemini/Qwen/Gemma/Llama/GPT-OSS/etc.), so keys are separate
  // lanes: parallel agents/models each use a DIFFERENT key lane instead
  // of every key firing on every job (that would burn quotas for nothing).
  const numbered = [env.XKIRO_API_KEY, env.FREE_LLM_API_KEY,
    ...[2,3,4,5].map((n) => env[`XKIRO_API_KEY_${n}`])];
  const all = [...numbered, ...String(env.XKIRO_API_KEYS || '').split(',')]
    .map((k) => String(k || '').trim()).filter(Boolean);
  return [...new Set(all)];
}
/** One key lane per job/agent (stable), so parallel agents spread across
 *  keys and their separate quotas instead of doubling every call. */
const JOB_ORDER = ['clipping','hook','caption','motion','qc','cut','translate','hinglish','thumbnailPrompt','title','image','tts','clipTitle','viralHook','socialCaption','hashtags','descriptions','categorization','summarization','timestamp','videoUnderstanding','subtitleCorrection','chatbot','moderation','thumbnailText'];
function xkiroLane(job, env = process.env) {
  const keys = xkiroKeys(env);
  if (!keys.length) return null;
  const i = Math.max(0, JOB_ORDER.indexOf(job));
  return { key: keys[i % keys.length], lane: (i % keys.length) + 1, lanes: keys.length };
}
async function xkiroChat(apiKey, model, messages, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${XKIRO_BASE}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages, temperature: 0.2, response_format: { type: 'json_object' } }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Xkiro ${model} HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
    const data = await res.json();
    return data.choices?.[0]?.message?.content || '{}';
  } finally { clearTimeout(timer); }
}
/** Every key x primary model fires in PARALLEL (not rotation), first valid
 *  wins; fallback models only if all primaries fail. XKIRO_MODEL env, if
 *  set, is prepended as an extra primary (operator override). */
async function xkiroJob(job, messages, { timeoutMs = 12000, validate = (t) => t, env = process.env } = {}) {
  const keys = xkiroKeys(env);
  if (!keys.length) throw new Error('XKIRO_API_KEY is not set');
  const { primary, fallback } = jobModels(job);
  const primaries = env.XKIRO_MODEL ? [...new Set([env.XKIRO_MODEL, ...primary])] : primary;
  const attempt = (models) => Promise.any(models.map(async (model, mi) => {
    const key = keys[(Math.max(0, JOB_ORDER.indexOf(job)) + mi) % keys.length];
    const raw = await xkiroChat(key, model, messages, timeoutMs);
    const out = validate(raw, model);
    if (out == null || out === false) throw new Error(`Xkiro ${model} invalid output`);
    return { out, model };
  }));
  try { return await attempt(primaries); }
  catch (e) { if (!fallback.length) throw e; return attempt(fallback); }
}
const parseJson = (raw) => {
  const text = String(raw || '').replace(/```(?:json)?/gi, '').trim();
  const match = text.match(/\{[\s\S]*\}/);
  return JSON.parse(match ? match[0] : text);
};
async function findViralMomentsXkiro(transcript, duration, settings = {}) {
  const { buildPrompt, validateClips } = require('./clipSelection');
  const prompt = buildPrompt(transcript, duration, settings);
  // Timestamp selection = Reasoning LLM lane (Very high priority).
  const { out, model } = await xkiroJob('timestamp', [{ role: 'user', content: prompt }],
    { timeoutMs: 20000, validate: (raw) => validateClips(parseJson(raw), duration, settings, transcript) });
  return { ...out, model };
}
/** SenseNova U1.5 Lite image (async job API). 20 free/rolling-24h/account;
 *  after that 402 at $0 wallet. Returns CDN URL; failure = use BYOK. */
async function xkiroImage(prompt, aspectRatio = '16:9', { timeoutMs = 180000 } = {}) {
  const keys = xkiroKeys();
  if (!keys.length) throw new Error('XKIRO_API_KEY is not set');
  const headers = { Authorization: `Bearer ${xkiroLane('image').key}`, 'Content-Type': 'application/json' };
  const submit = await fetch(`${XKIRO_BASE}/images/generations`, {
    method: 'POST', headers,
    body: JSON.stringify({ model: IMAGE_MODEL, prompt: String(prompt).slice(0, 4000), n: 1, aspect_ratio: aspectRatio }),
    signal: AbortSignal.timeout(30000),
  });
  const job = await submit.json().catch(() => null);
  if (!submit.ok) throw new Error(`Xkiro image HTTP ${submit.status}: ${job?.error?.code || job?.error?.message || ''}`.slice(0, 160));
  if (job?.data?.[0]?.url) return job.data[0].url;
  const id = job?.id || job?.data?.[0]?.id;
  if (!id) throw new Error('Xkiro image: no job id');
  const deadline = Date.now() + timeoutMs;
  let delay = 3000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, delay)); delay = Math.min(delay * 1.5, 10000);
    const res = await fetch(`${XKIRO_BASE}/images/generations/${encodeURIComponent(id)}`,
      { headers, signal: AbortSignal.timeout(30000) });
    const body = await res.json().catch(() => null);
    if (body?.status === 'succeeded' && body?.data?.[0]?.url) return body.data[0].url;
    if (body?.status && body.status !== 'processing' && body.status !== 'queued')
      throw new Error(`Xkiro image job ${body.status}`);
  }
  throw new Error('Xkiro image timed out');
}
/** TTS via xkiro-voice (POST /v1/audio/speech, mp3). Chars count toward
 *  shared free tokens. VIP is non-commercial preview — not used for users. */
async function xkiroSpeech(text, { voice, timeoutMs = 60000 } = {}) {
  const keys = xkiroKeys();
  if (!keys.length) throw new Error('XKIRO_API_KEY is not set');
  const res = await fetch(`${XKIRO_BASE}/audio/speech`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${xkiroLane('tts').key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: TTS_MODEL, input: String(text).slice(0, 4000),
      response_format: 'mp3', ...(voice ? { voice } : {}) }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Xkiro speech HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 160)}`);
  return Buffer.from(await res.arrayBuffer());
}
module.exports = { xkiroChat, xkiroKeys, xkiroLane, xkiroJob, jobModels, xkiroSummary, parseJson,
  findViralMomentsXkiro, xkiroImage, xkiroSpeech, XKIRO_MODEL, XKIRO_BASE, JOB_MODELS, IMAGE_MODEL, TTS_MODEL };
