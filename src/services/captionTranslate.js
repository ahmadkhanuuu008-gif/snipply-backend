// Caption translation: translate Whisper word timings to another language
// before ASS burn-in. Groq first ($0), Gemini fallback if GEMINI_API_KEY set.
// Timing is preserved approximately: translated words are redistributed
// evenly across each original line's time span.

const CAPTION_LANGUAGES = [
  'English', 'Spanish', 'French', 'German', 'Portuguese', 'Italian', 'Dutch',
  'Russian', 'Hindi', 'Japanese', 'Korean', 'Chinese', 'Arabic', 'Urdu', 'Hinglish',
];

let groqClient = null;
function getGroq() {
  if (!process.env.GROQ_API_KEY) return null;
  if (!groqClient) groqClient = new (require('groq-sdk'))({ apiKey: process.env.GROQ_API_KEY });
  return groqClient;
}

const isHinglish = (language) => /^hinglish$/i.test(String(language || '').trim());
// Hinglish = Hindi/Urdu speech written in Roman letters ("aap kaise ho"),
// keeping English words as English. Never Devanagari / Urdu script.
function translatePrompt(lines, language) {
  const task = isHinglish(language)
    ? 'Rewrite each caption line in Hinglish: Hindi/Urdu words in Roman (Latin) letters exactly like people type them, e.g. "aap kaise ho", "mujhe ye video bahut pasand hai". Keep English words in English. Do NOT translate Hindi/Urdu into English and do NOT use Devanagari or Urdu script — Roman letters only.'
    : `Translate each caption line to ${language}. Keep meaning, keep it short for subtitles.`;
  return `${task} Return ONLY JSON: {"lines":["...", "..."]} with exactly ` +
    `${lines.length} lines, same order.\n\n` +
    lines.map((l, i) => `${i + 1}. ${l}`).join('\n').slice(0, 12000);
}

async function translateLinesGroq(lines, language) {
  const groq = getGroq();
  if (!groq) throw new Error('GROQ_API_KEY not set');
  const model = process.env.GROQ_TRANSLATE_MODEL || process.env.GROQ_MOMENTS_MODEL || 'llama-3.3-70b-versatile';
  const completion = await groq.chat.completions.create({
    model,
    messages: [{
      role: 'user',
      content: translatePrompt(lines, language),
    }],
    temperature: 0.3,
    response_format: { type: 'json_object' },
  });
  const parsed = JSON.parse(completion.choices?.[0]?.message?.content || '{}');
  if (!Array.isArray(parsed.lines) || parsed.lines.length !== lines.length) {
    throw new Error('Groq translation line count mismatch');
  }
  return parsed.lines.map((l) => String(l).trim());
}

async function translateLinesGemini(lines, language) {
  if (!process.env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY not set');
  const { GoogleGenerativeAI } = require('@google/generative-ai');
  const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
  const model = genAI.getGenerativeModel({ model: process.env.GEMINI_MODEL || 'gemini-2.0-flash' });
  const result = await model.generateContent(translatePrompt(lines, language));
  const text = result.response.text().replace(/```json|```/g, '').trim();
  const parsed = JSON.parse(text);
  if (!Array.isArray(parsed.lines) || parsed.lines.length !== lines.length) {
    throw new Error('Gemini translation line count mismatch');
  }
  return parsed.lines.map((l) => String(l).trim());
}

// whisperData: { words:[{word,start,end}], segments:[...] }
// Returns a NEW whisperData with translated words (original untouched).
// On any failure returns the original (captions still burn, untranslated).
async function translateWhisperData(whisperData, language) {
  if (!language || /^english$/i.test(language)) return whisperData;
  const words = Array.isArray(whisperData?.words) ? whisperData.words : [];
  if (!words.length) return whisperData;

  // Group into ~6-word lines for translation context.
  const groups = [];
  for (let i = 0; i < words.length; i += 6) groups.push(words.slice(i, i + 6));
  const lines = groups.map((g) => g.map((w) => w.word.trim()).join(' '));

  let translated;
  try {
    // Xkiro assigned model first: Cohere Command A Translate for languages,
    // Qwen3.7 Plus for Hinglish (Roman Hindi/Urdu). Groq/Gemini fallback.
    const { xkiroJob, parseJson, xkiroKeys } = require('./xkiro');
    if (!xkiroKeys().length) throw new Error('no xkiro key');
    const job = isHinglish(language) ? 'hinglish' : 'translate';
    const { out } = await xkiroJob(job, [{ role: 'user', content: translatePrompt(lines, language) }],
      { timeoutMs: 15000, validate: (raw) => {
        const parsed = parseJson(raw);
        if (!Array.isArray(parsed.lines) || parsed.lines.length !== lines.length) return null;
        return parsed.lines.map((l) => String(l).trim());
      } });
    translated = out;
  } catch (err0) {
    console.log(`[translate] Xkiro failed: ${err0.message.slice(0, 120)} — Groq fallback`);
    try {
      translated = await translateLinesGroq(lines, language);
    } catch (err1) {
      console.log(`[translate] Groq failed: ${err1.message.slice(0, 120)}`);
      try {
        translated = await translateLinesGemini(lines, language);
      } catch (err2) {
        console.log(`[translate] Gemini failed: ${err2.message.slice(0, 120)} — keeping original`);
        return whisperData;
      }
    }
  }

  const newWords = [];
  groups.forEach((g, gi) => {
    const start = g[0].start;
    const end = g[g.length - 1].end;
    const parts = translated[gi].split(/\s+/).filter(Boolean);
    if (!parts.length) return;
    const step = Math.max(0.05, (end - start) / parts.length);
    parts.forEach((word, i) => {
      newWords.push({ word, start: start + i * step, end: Math.min(end, start + (i + 1) * step) });
    });
  });

  return {
    ...whisperData,
    words: newWords,
    segments: [{ text: translated.join(' '), start: newWords[0]?.start || 0, end: newWords[newWords.length - 1]?.end || 0 }],
    translatedTo: language,
  };
}

module.exports = { CAPTION_LANGUAGES, translateWhisperData, translatePrompt, isHinglish };
