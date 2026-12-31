// Browser Whisper transcript (Transformers.js in the user's own browser):
// unlimited/free primary transcription. The client sends word timestamps;
// this sanitizer is the trust boundary — anything malformed returns null
// and the caller falls back to Groq Whisper, never a broken job.
const MAX_WORDS = 30000;
const MAX_TIME = 6 * 60 * 60; // 6h

function sanitizeBrowserTranscript(input, durationSeconds) {
  if (!input || typeof input !== 'object' || !Array.isArray(input.words)) return null;
  const words = [];
  for (const w of input.words.slice(0, MAX_WORDS)) {
    if (!w || typeof w !== 'object') continue;
    const word = String(w.word ?? w.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
    const start = Number(w.start);
    let end = Number(w.end);
    if (!word || !Number.isFinite(start) || start < 0 || start > MAX_TIME) continue;
    if (!Number.isFinite(end) || end < start) end = start + 0.3;
    end = Math.min(end, start + 5, MAX_TIME);
    words.push({ word, start: Math.round(start * 1000) / 1000, end: Math.round(end * 1000) / 1000 });
  }
  if (words.length < 3) return null;
  words.sort((a, b) => a.start - b.start);
  // Mismatch guard: transcript must belong to this video's timeline.
  const dur = Number(durationSeconds);
  if (Number.isFinite(dur) && dur > 0) {
    if (words[0].start > dur) return null;
    if (words[words.length - 1].end > dur + 2) return null;
  }
  // Segments for sentence snapping: split on >0.8s gaps or 14 words.
  const segments = [];
  let cur = null;
  for (const w of words) {
    if (!cur || w.start - cur.end > 0.8 || cur.words.length >= 14) {
      cur = { start: w.start, end: w.end, text: w.word, words: [w] };
      segments.push(cur);
    } else {
      cur.end = w.end; cur.text += ` ${w.word}`; cur.words.push(w);
    }
  }
  const language = typeof input.language === 'string'
    ? input.language.replace(/[^A-Za-z-]/g, '').slice(0, 12) : '';
  return {
    text: words.map((w) => w.word).join(' '),
    words,
    segments: segments.map(({ start, end, text }) => ({ start, end, text })),
    language,
    source: 'browser-whisper',
  };
}

module.exports = { sanitizeBrowserTranscript, MAX_WORDS };
