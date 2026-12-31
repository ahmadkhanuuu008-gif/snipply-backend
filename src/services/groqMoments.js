// Groq LLM fallback for finding viral moments (last resort in fallback chain).
// Uses the same settings-aware prompt and validation as Gemini/OpenRouter.
const Groq = require('groq-sdk');
const { buildPrompt, validateClips } = require('./clipSelection');

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

const GROQ_MODEL = process.env.GROQ_MOMENTS_MODEL || 'llama-3.3-70b-versatile';

async function findViralMomentsGroq(transcript, duration, settings = {}) {
  if (!process.env.GROQ_API_KEY) {
    throw new Error('GROQ_API_KEY is not set — Groq moment finding unavailable');
  }

  const prompt = buildPrompt(transcript, duration, settings);

  const completion = await groq.chat.completions.create({
    model: GROQ_MODEL,
    messages: [
      { role: 'user', content: prompt },
    ],
    temperature: 0.6,
    response_format: { type: 'json_object' },
  });

  const text = completion.choices?.[0]?.message?.content || '{}';
  const parsed = JSON.parse(text);

  return validateClips(parsed, duration, settings, transcript);
}

module.exports = { findViralMomentsGroq, GROQ_MODEL };
