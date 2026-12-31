// Xkiro free models (OpenAI-compatible) for clipping + Auto Edit agents.
// Base https://api.xkiro.com/v1 — free plan: 500K free-model tokens/day
// (1M verified), resets 00:00 UTC, shared by ALL Snipply users on this key.
// Default free model verified in public GET /v1/models (access_tier free):
// qwen/qwen3.7-flash:free. Override with XKIRO_MODEL. Keys: XKIRO_API_KEY
// and/or comma list XKIRO_API_KEYS; all keys fire in parallel, first good
// result wins (not rotation). Key values never logged/returned.
const XKIRO_BASE = process.env.XKIRO_BASE_URL || 'https://api.xkiro.com/v1';
const XKIRO_MODEL = () => process.env.XKIRO_MODEL || 'qwen/qwen3.7-flash:free';

function xkiroKeys(env = process.env) {
  const all = [env.XKIRO_API_KEY, ...String(env.XKIRO_API_KEYS || '').split(',')]
    .map((k) => String(k || '').trim()).filter(Boolean);
  return [...new Set(all)];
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

/** Clipping: viral moments via Xkiro free model, all keys in parallel. */
async function findViralMomentsXkiro(transcript, duration, settings = {}) {
  const keys = xkiroKeys();
  if (!keys.length) throw new Error('XKIRO_API_KEY is not set — Xkiro moment finding unavailable');
  const { buildPrompt, validateClips } = require('./clipSelection');
  const prompt = buildPrompt(transcript, duration, settings);
  return Promise.any(keys.map(async (key) => {
    const raw = await xkiroChat(key, XKIRO_MODEL(), [{ role: 'user', content: prompt }], 15000);
    const text = raw.replace(/```(?:json)?/gi, '').trim();
    const match = text.match(/\{[\s\S]*\}/);
    return validateClips(JSON.parse(match ? match[0] : text), duration, settings);
  }));
}

module.exports = { xkiroChat, xkiroKeys, findViralMomentsXkiro, XKIRO_MODEL, XKIRO_BASE };
