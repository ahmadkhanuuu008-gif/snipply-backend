// Auto hook: viral hook / headline via Creative LLM lane (viralHook), Groq fallback ($0).
// Same pattern as src/services/groqMoments.js (groq-sdk, GROQ_API_KEY).

let client = null;
function getClient() {
  if (!process.env.GROQ_API_KEY) return null;
  if (!client) client = new (require('groq-sdk'))({ apiKey: process.env.GROQ_API_KEY });
  return client;
}

// type: 'viral' (top of video, first 3 seconds) | 'headline' (top, whole video)
// Returns hook text string, or null if AI unavailable (caller then skips hook).
async function generateHookText(transcript, type = 'viral') {
  const groq = getClient();
  const text = String(transcript || '').trim();
  if (!text) return null;
  const model = process.env.GROQ_HOOK_MODEL || process.env.GROQ_MOMENTS_MODEL || 'llama-3.3-70b-versatile';
  const kind = type === 'headline'
    ? 'a short headline shown at the top of the whole video'
    : 'a viral hook shown at the top for the first 3 seconds that makes viewers stop scrolling';
  const promptText =
          `Write ${kind} for this short video clip. Max 7 words, punchy, ` +
          `no hashtags, no quotes, no emoji. Return ONLY JSON: {"hook":"..."}\n\n` +
          `TRANSCRIPT:\n${text.slice(0, 6000)}`;
  try {
    const { xkiroJob, parseJson, xkiroKeys } = require('./xkiro');
    if (xkiroKeys().length) {
      const { out } = await xkiroJob('viralHook', [{ role: 'user', content: promptText }],
        { timeoutMs: 10000, validate: (raw) => {
          const h = String(parseJson(raw).hook || '').replace(/["#]/g, '').trim().slice(0, 90);
          return h || null;
        } });
      if (out) return out;
    }
  } catch (err) { console.log(`[autoHook] Xkiro failed: ${err.message.slice(0, 100)} — Groq fallback`); }
  if (!groq) return null;
  try {
    const completion = await groq.chat.completions.create({
      model,
      messages: [{
        role: 'user',
        content:
          `Write ${kind} for this short video clip. Max 7 words, punchy, ` +
          `no hashtags, no quotes, no emoji. Return ONLY JSON: {"hook":"..."}\n\n` +
          `TRANSCRIPT:\n${text.slice(0, 6000)}`,
      }],
      temperature: 0.8,
      response_format: { type: 'json_object' },
    });
    const parsed = JSON.parse(completion.choices?.[0]?.message?.content || '{}');
    const hook = String(parsed.hook || '').replace(/["#]/g, '').trim().slice(0, 90);
    return hook || null;
  } catch (err) {
    console.log(`[autoHook] generation failed: ${err.message.slice(0, 120)}`);
    return null;
  }
}

// Build the autoHook option object consumed by captions.buildAssFile.
// settings: { autoHookEnabled, autoHookType, autoHookText, showHookOnly }
async function resolveAutoHook(settings = {}, transcript = '') {
  if (!settings.autoHookEnabled) return null;
  const type = settings.autoHookType === 'headline' ? 'headline' : 'viral';
  const text = String(settings.autoHookText || '').trim() || await generateHookText(transcript, type);
  if (!text) return null;
  return { enabled: true, type, text, showHookOnly: !!settings.showHookOnly };
}

module.exports = { generateHookText, resolveAutoHook };
