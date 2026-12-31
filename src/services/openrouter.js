// OpenRouter client for free model fallbacks in the viral-moment selection chain.
// Each call has a hard ~10s timeout so a slow/dead free model doesn't stall the job.
// Models are text-only (read transcript, propose clips) — not audio/transcription models.
//
// NOTE: Free model IDs on OpenRouter change over time. Verify current IDs at
// https://openrouter.ai/models?q=free before deploying to production.

const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

async function openRouterChat(apiKey, model, messages, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(`${OPENROUTER_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://snipplytools.vercel.app',
        'X-Title': 'Snipply',
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.6,
        response_format: { type: 'json_object' },
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`OpenRouter ${model} HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }

    const data = await res.json();
    return data.choices?.[0]?.message?.content || '{}';
  } finally {
    clearTimeout(timer);
  }
}

// Find viral moments via a specific OpenRouter model.
// Uses the same settings-aware prompt and validation as Gemini.
async function findViralMomentsOpenRouter(apiKey, model, transcript, duration, settings = {}) {
  if (!apiKey) {
    throw new Error('OPENROUTER_API_KEY is not set — OpenRouter moment finding unavailable');
  }

  const { buildPrompt, validateClips } = require('./clipSelection');
  const prompt = buildPrompt(transcript, duration, settings);

  const raw = await openRouterChat(apiKey, model, [
    { role: 'user', content: prompt },
  ], 10000);

  const text = raw.replace(/```(?:json)?/gi, '').trim();
  const match = text.match(/\{[\s\S]*\}/);
  const parsed = JSON.parse(match ? match[0] : text);

  return validateClips(parsed, duration, settings, transcript);
}

module.exports = { openRouterChat, findViralMomentsOpenRouter };
