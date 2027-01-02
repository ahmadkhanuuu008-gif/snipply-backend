// Ahmad's backend model-routing list (2027-01-02). The AI decides/writes;
// it never replaces the deterministic engines:
//   - FFmpeg still cuts, reframes and burns captions (src/services/ffmpeg.js)
//   - Browser Whisper is still primary transcription, Groq Whisper fallback
//     (src/services/browserTranscript.js, src/services/whisper.js)
// Every AI job below runs on EXISTING free models/keys only (Xkiro free
// lanes, Groq/Gemini/OpenRouter fallbacks already configured). No new key
// is ever required: if a lane is drained/down, the deterministic fallback
// in this file (or the caller's) keeps the feature working at $0.
// Jobs code can do reliably (categorization, moderation pre-check,
// hashtag cleanup, summary/social/thumbnail fallbacks) run in code first
// and only spend AI tokens where the list asks for a model.
// Lazy require: clipMetadata requires this file, avoid a load cycle.
const meta = () => require('./clipMetadata');
const cleanText = (v, m) => meta().cleanText(v, m);
const sanitizeHashtags = (v) => meta().sanitizeHashtags(v);

// feature -> { tier (Ahmad's list), priority, job (xkiro lane or engine) }
const MODEL_ROUTING = {
  clipTitle:          { tier: 'Fast LLM',               priority: 'Medium',    job: 'clipTitle' },
  viralHooks:         { tier: 'Creative LLM',           priority: 'High',      job: 'viralHook' },
  socialCaptions:     { tier: 'Fast creative LLM',      priority: 'Medium',    job: 'socialCaption' },
  hashtags:           { tier: 'Fast LLM',               priority: 'Low',       job: 'hashtags' },
  clipDescriptions:   { tier: 'Fast LLM',               priority: 'Low',       job: 'descriptions' },
  categorization:     { tier: 'Small instruction model', priority: 'Low',      job: 'categorization' },
  summarization:      { tier: 'Fast LLM',               priority: 'Medium',    job: 'summarization' },
  timestampSelection: { tier: 'Reasoning LLM',          priority: 'Very high', job: 'timestamp' },
  videoUnderstanding: { tier: 'Multimodal model',       priority: 'High',      job: 'videoUnderstanding' },
  audioUnderstanding: { tier: 'Audio-capable model',    priority: 'High',      job: 'browser-whisper' },
  subtitleCorrection: { tier: 'Language-specialized LLM', priority: 'Medium',  job: 'subtitleCorrection' },
  translation:        { tier: 'Multilingual LLM',       priority: 'Medium',    job: 'translate' },
  chatbotSupport:     { tier: 'Fast instruction model', priority: 'Medium',    job: 'chatbot' },
  moderation:         { tier: 'Moderation model',       priority: 'High',      job: 'moderation' },
  thumbnailText:      { tier: 'Creative LLM',           priority: 'Medium',    job: 'thumbnailText' },
  // Deterministic engines the AI must not abandon:
  transcription:      { tier: 'Browser Whisper (user device)', priority: 'Very high', job: 'browser-whisper' },
  cutAndRender:       { tier: 'FFmpeg',                 priority: 'Very high', job: 'ffmpeg' },
};

function routingSummary() {
  const { jobModels } = require('./xkiro');
  const out = {};
  for (const [feature, spec] of Object.entries(MODEL_ROUTING)) {
    out[feature] = { ...spec };
    if (!['browser-whisper', 'ffmpeg'].includes(spec.job)) {
      try { out[feature].models = jobModels(spec.job).primary; } catch {}
    }
  }
  return out;
}

/** One routed AI call on the feature's existing free lane. Returns the
 *  validated output or null (never throws) so callers use their fallback. */
async function routedJob(feature, prompt, { validate, timeoutMs = 12000, xkiroJobImpl } = {}) {
  const spec = MODEL_ROUTING[feature];
  if (!spec || ['browser-whisper', 'ffmpeg'].includes(spec.job)) return null;
  try {
    const job = xkiroJobImpl || require('./xkiro').xkiroJob;
    const { parseJson } = require('./xkiro');
    const { out } = await job(spec.job, [{ role: 'user', content: prompt }], {
      timeoutMs,
      validate: validate || ((raw) => parseJson(raw)),
    });
    return out ?? null;
  } catch { return null; }
}

// --- Deterministic fallbacks (code handles these; AI only improves) ---
const CATEGORIES = [
  ['Business & Money', /\b(business|money|sales|marketing|startup|invest|profit|client|revenue|brand)\b/i],
  ['Tech & AI', /\b(ai|software|app|code|coding|computer|tech|robot|data|internet)\b/i],
  ['Fitness & Health', /\b(workout|gym|muscle|diet|protein|health|exercise|weight|fitness)\b/i],
  ['Education', /\b(learn|study|school|exam|teach|lesson|history|science|math)\b/i],
  ['Comedy', /\b(funny|joke|laugh|comedy|prank|hilarious)\b/i],
  ['Gaming', /\b(game|gaming|player|level|boss|minecraft|fortnite)\b/i],
  ['Motivation', /\b(discipline|success|mindset|never give up|habit|focus|goal)\b/i],
  ['News & Politics', /\b(news|government|election|president|war|policy)\b/i],
  ['Food', /\b(recipe|cook|food|taste|kitchen|restaurant)\b/i],
  ['Travel', /\b(travel|flight|hotel|country|city|trip|tour)\b/i],
];
function categorizeContent(text) {
  const t = String(text || '');
  for (const [name, re] of CATEGORIES) if (re.test(t)) return name;
  return 'Entertainment';
}

// Moderation pre-check in code (spam/scam signals). Flags only — never
// silently deletes user content; the moderation lane can review flags.
function moderateText(text) {
  const t = String(text || '');
  const flags = [];
  if (/\b(free money|guaranteed profit|crypto giveaway|send \d+ (btc|eth|usdt)|double your money)\b/i.test(t)) flags.push('scam');
  if ((t.match(/https?:\/\//g) || []).length >= 4) flags.push('link-spam');
  if (/(.)\1{14,}/.test(t)) flags.push('spam-repeat');
  return { flagged: flags.length > 0, flags };
}

function summarizeFallback(text, max = 220) {
  const t = cleanText(text, 4000);
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return (end > 60 ? cut.slice(0, end + 1) : `${cut.trim()}…`);
}

function socialCaptionFallback({ title = '', description = '', hashtags = [] } = {}) {
  const tags = sanitizeHashtags(hashtags).slice(0, 6).join(' ');
  return cleanText([cleanText(title, 100), summarizeFallback(description, 140), tags].filter(Boolean).join('\n'), 400);
}

function thumbnailTextFallback(title) {
  const words = cleanText(title, 80).replace(/[^\p{L}\p{N} ?!%$]/gu, '').split(/\s+/).filter(Boolean);
  const picked = words.filter((w) => w.length > 2).slice(0, 4);
  return (picked.length ? picked : words.slice(0, 3)).join(' ').toUpperCase().slice(0, 32);
}

/** Subtitle correction that can never break caption timing: fixes spacing
 *  and punctuation of the TEXT only; word timestamps are untouched, so
 *  FFmpeg/ASS burn-in stays exactly in sync. */
function correctSubtitleText(text) {
  return String(text || '')
    .replace(/\s+([,.!?;:])/g, '$1')
    .replace(/([,.!?;:])([A-Za-z])/g, '$1 $2')
    .replace(/\bi\b/g, 'I')
    .replace(/\s+/g, ' ')
    .trim();
}

module.exports = {
  MODEL_ROUTING, routingSummary, routedJob,
  categorizeContent, moderateText, summarizeFallback,
  socialCaptionFallback, thumbnailTextFallback, correctSubtitleText,
};
