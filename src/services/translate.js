// Caption translation via Groq-first, Gemini fallback.
// Translates whole caption LINES (not words) in one batched JSON call so the
// original whisper timings are preserved exactly — the renderer keeps the
// original start/end and only swaps the text.
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { Groq } = require('groq-sdk');
const { LANGUAGES } = require('./settingsSchema');

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

function langName(code) {
  const l = LANGUAGES.find((x) => x.code === code);
  return l ? l.name : code;
}

/** Try Groq first; fall back to Gemini; if neither, keep source text. */
async function translateLines(lines, targetCode, opts = {}) {
  if (!Array.isArray(lines) || lines.length === 0) return [];
  if (!targetCode || targetCode === 'auto') return lines.slice();

  const BATCH = 30;
  const out = new Array(lines.length);

  for (let i = 0; i < lines.length; i += BATCH) {
    const chunk = lines.slice(i, i + BATCH);
    const spoken = opts.spokenLanguage && opts.spokenLanguage !== 'auto'
      ? langName(opts.spokenLanguage) : 'the source language';
    const target = langName(targetCode);

    // ── 1) Groq first ──────────────────────────────────────────────────────
    let arr = null;
    try {
      const model = process.env.GROQ_TRANSLATE_MODEL || 'llama-3.3-70b-versatile';
      const prompt = [
        `Translate these short video-caption lines from ${spoken} to ${target}.`,
        'Rules: return ONLY a JSON object {"lines": [...]} with an array of strings, same length and order as input, no commentary.',
        'Keep each line short (captions), preserve names/numbers/emojis, do not add punctuation that was not there.',
        `Input: ${JSON.stringify(chunk)}`,
      ].join('\n');
      const completion = await groq.chat.completions.create({
        model: model,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.1,
        response_format: { type: 'json_object' },
      });
      const text = completion.choices?.[0]?.message?.content || '{}';
      const jsonStr = text.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
      const parsed = JSON.parse(jsonStr);
      const linesOut = Array.isArray(parsed) ? parsed : parsed?.lines;
      if (Array.isArray(linesOut) && linesOut.length === chunk.length) {
        arr = linesOut;
      }
    } catch (err) {
      console.log(`[translate] Groq batch ${i / BATCH} failed: ${err.message.slice(0, 80)} — try Gemini`);
    }

    // ── 2) Gemini fallback ─────────────────────────────────────────────────
    if (arr === null) {
      try {
        const gemini = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
        const model = gemini.getGenerativeModel({
          model: process.env.TRANSLATE_MODEL || process.env.GEMINI_MODEL || 'gemini-2.5-flash',
        });
        const prompt = [
          `Translate these short video-caption lines from ${spoken} to ${target}.`,
          'Rules: return ONLY a JSON array of strings, same length and order as input, no commentary.',
          'Keep each line short (captions), preserve names/numbers/emojis, do not add punctuation that was not there.',
          `Input: ${JSON.stringify(chunk)}`,
        ].join('\n');
        const res = await model.generateContent(prompt);
        const text = res.response.text().trim();
        const jsonStr = text.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
        const arr2 = JSON.parse(jsonStr);
        if (Array.isArray(arr2) && arr2.length === chunk.length) {
          arr = arr2;
        }
      } catch (err) {
        console.log(`[translate] Gemini batch ${i / BATCH} failed: ${err.message.slice(0, 80)} — keep source`);
      }
    }

    // ── 3) Keep source ─────────────────────────────────────────────────────
    if (arr === null) {
      chunk.forEach((v, j) => { out[i + j] = v; });
      continue;
    }

    if (Array.isArray(arr) && arr.length === chunk.length) {
      arr.forEach((v, j) => { out[i + j] = typeof v === 'string' && v.trim() ? v : chunk[j]; });
    } else {
      chunk.forEach((v, j) => { out[i + j] = v; });
    }
  }
  return out;
}

module.exports = { translateLines };