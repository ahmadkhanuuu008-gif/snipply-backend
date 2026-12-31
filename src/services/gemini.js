// Viral moment finding via Google Gemini (first choice in fallback chain).
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { buildPrompt, validateClips } = require('./clipSelection');

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

// Model used for moment finding (text-only, not transcription)
const MOMENTS_MODEL = 'gemini-1.5-flash';

async function findViralMoments(transcript, duration, settings = {}) {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is not set — Gemini moment finding unavailable');
  }

  const model = genAI.getGenerativeModel({ model: MOMENTS_MODEL });
  const prompt = buildPrompt(transcript, duration, settings);

  const result = await model.generateContent(prompt);
  const raw = result.response.text();
  // Strip markdown code fences if present
  const text = raw.replace(/```(?:json)?/gi, '').trim();

  // Validate and parse JSON
  const match = text.match(/\{[\s\S]*\}/);
  const parsed = JSON.parse(match ? match[0] : text);

  // Shared validation: clamped duration, score sort, title required
  return validateClips(parsed, duration, settings, transcript);
}

module.exports = { findViralMoments, buildPrompt, MOMENTS_MODEL };
