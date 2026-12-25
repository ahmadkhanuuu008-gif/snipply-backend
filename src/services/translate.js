// Caption translation (written language) via Gemini free tier.
// Translates whole caption LINES (not words) in one batched JSON call so the
// original whisper timings are preserved exactly — the renderer keeps the
// original start/end and only swaps the text.
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { LANGUAGES } = require('./settingsSchema');

function langName(code) {
  const l = LANGUAGES.find((x) => x.code === code);
  return l ? l.name : code;
}

let client = null;
function getClient() {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is not set — translation unavailable');
  }
  if (!client) client = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
  return client;
}

const BATCH = 30;

/**
 * Translate caption lines to `targetCode`.
 * @param {string[]} lines source texts (already grouped, in order)
 * @param {string} targetCode ISO-639-1 code from settingsSchema
 * @param {{spokenLanguage?: string}} opts
 * @returns {Promise<string[]>} translated lines (same length; original on failure)
 */
async function translateLines(lines, targetCode, opts = {}) {
  if (!Array.isArray(lines) || lines.length === 0) return [];
  if (!targetCode || targetCode === 'auto') return lines.slice();

  const model = getClient().getGenerativeModel({
    model: process.env.TRANSLATE_MODEL || process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  });

  const out = new Array(lines.length);
  for (let i = 0; i < lines.length; i += BATCH) {
    const chunk = lines.slice(i, i + BATCH);
    const prompt = [
      `Translate these short video-caption lines from ${opts.spokenLanguage && opts.spokenLanguage !== 'auto' ? langName(opts.spokenLanguage) : 'the source language'} to ${langName(targetCode)}.`,
      'Rules: return ONLY a JSON array of strings, same length and order as input, no commentary.',
      'Keep each line short (captions), preserve names/numbers/emojis, do not add punctuation that was not there.',
      `Input: ${JSON.stringify(chunk)}`,
    ].join('\n');

    try {
      const res = await model.generateContent(prompt);
      const text = res.response.text().trim();
      const jsonStr = text.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
      const arr = JSON.parse(jsonStr);
      if (Array.isArray(arr) && arr.length === chunk.length) {
        arr.forEach((v, j) => { out[i + j] = typeof v === 'string' && v.trim() ? v : chunk[j]; });
      } else {
        chunk.forEach((v, j) => { out[i + j] = v; });
      }
    } catch (err) {
      console.log(`[translate] batch ${i / BATCH} failed: ${err.message.slice(0, 120)} — keeping source text`);
      chunk.forEach((v, j) => { out[i + j] = v; });
    }
  }
  return out;
}

module.exports = { translateLines };
