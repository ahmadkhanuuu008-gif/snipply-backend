// Whisper transcription via Groq (no local model hosting needed).
// Model: whisper-large-v3-turbo by default (faster/cheaper than large-v3,
// same word-timestamp quality for captions). Override with WHISPER_MODEL.
// Browser alternative: Clipmint runs Whisper Tiny/Base/Small client-side
// (Transformers.js/WASM) at $0 server cost — see README "Captions & Whisper".
const Groq = require('groq-sdk');
const fs = require('fs');
const { buildPrompt, validateClips } = require('./clipSelection');

let client = null;
function getClient() {
  if (!process.env.GROQ_API_KEY) {
    throw new Error('GROQ_API_KEY is not set — Whisper transcription unavailable');
  }
  if (!client) client = new Groq({ apiKey: process.env.GROQ_API_KEY });
  return client;
}

async function transcribeAudio(audioFilePath, options = {}) {
  const groq = getClient();
  const params = {
    file: fs.createReadStream(audioFilePath),
    model: options.model || process.env.WHISPER_MODEL || 'whisper-large-v3-turbo',
    response_format: 'verbose_json',
    timestamp_granularities: ['word', 'segment'],
  };
  if (options.language) params.language = options.language;
  try {
    return await groq.audio.transcriptions.create(params);
  } catch (err) {
    // One retry on transient failures (rate limit / 5xx / network)
    const status = err && (err.status || err.statusCode);
    if (status === 429 || (status >= 500 && status < 600) || !status) {
      await new Promise((r) => setTimeout(r, 2000));
      params.file = fs.createReadStream(audioFilePath);
      return groq.audio.transcriptions.create(params);
    }
    throw err;
  }
}

module.exports = { transcribeAudio };
