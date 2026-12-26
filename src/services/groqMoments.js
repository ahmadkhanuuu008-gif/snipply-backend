// Groq LLM for finding viral moments (Groq-first chain, with Gemini fallback).
const Groq = require('groq-sdk');

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

/** Build the moments prompt from Clip Settings — mirrors gemini.js buildPrompt. */
function buildMomentsPrompt(transcript, duration, settings = {}) {
  const count = settings.clipCount && settings.clipCount !== 'auto'
    ? String(settings.clipCount)
    : '3-5';
  const lengthRange = !settings.clipLength || settings.clipLength === 'auto'
    ? '20-60'
    : (({ '30': '20-30', '60': '45-60', '90': '70-90' }[String(settings.clipLength)] || '20-60'));
  const [rangeMin, rangeMax] = lengthRange.split('-').map(Number);
  const focus = settings.contentFocus
    ? `Prioritize moments related to: ${settings.contentFocus}.`
    : '';
  const language = settings.spokenLanguage && settings.spokenLanguage !== 'auto'
    ? `The spoken language of the video is ${settings.spokenLanguage}.`
    : '';
  const maxClips = /^\d+$/.test(count) ? Number(count) : 5;

  return `
You are an expert short-form video editor. Analyze this transcript and find
the most engaging, viral-worthy moments for short-form content.
${language}
Transcript: ${transcript}
Video duration: ${duration} seconds

Find ${count === '3-5' ? '3 to 5' : `exactly ${count}`} clips from this transcript, each ${rangeMin} to ${rangeMax} seconds long. ${focus}

Return ONLY valid JSON with this exact structure, no other text:
{
  "clips": [
    {
      "start": 10.5,
      "end": 45.2,
      "title": "Short catchy title",
      "reason": "Why this moment is viral",
      "score": 87
    }
  ]
}

Rules:
- start and end must be valid numbers within 0 and ${duration}
- end must always be greater than start
- each clip must be between ${Math.max(5, rangeMin - 5)} and ${rangeMax + 15} seconds long
- score is 0-100 representing viral potential
- return maximum ${maxClips} clips
`;
}

function maxClipsFor(settings) {
  const count = settings.clipCount && settings.clipCount !== 'auto' ? String(settings.clipCount) : '5';
  return /^\d+$/.test(count) ? Math.max(1, Number(count)) : 5;
}

async function findViralMomentsGroq(transcript, duration, settings = {}) {
  const model = process.env.GROQ_MOMENTS_MODEL || 'llama-3.3-70b-versatile';
  const prompt = buildMomentsPrompt(transcript, duration, settings);

  const completion = await groq.chat.completions.create({
    model,
    messages: [{ role: 'user', content: prompt }],
    temperature: 0.6,
    response_format: { type: 'json_object' },
  });

  const text = completion.choices?.[0]?.message?.content || '{}';
  const parsed = JSON.parse(text);
  let clips = Array.isArray(parsed.clips) ? parsed.clips : [];

  clips = clips
    .map((c) => ({
      start: Number(c.start) || 0,
      end: Number(c.end) || (Number(c.start) || 0) + 45,
      title: String(c.title || 'Catchy moment').slice(0, 120),
      reason: typeof c.reason === 'string' ? c.reason : undefined,
      score: Math.max(0, Math.min(100, Number(c.score) || 75)),
    }))
    .filter((c) => c.end > c.start)
    .map((c) => ({
      ...c,
      start: Math.max(0, Math.min(c.start, Math.max(0, duration - 5))),
      end: Math.min(c.end, duration),
    }))
    .filter((c) => c.end > c.start);

  if (clips.length === 0) throw new Error('No clips from Groq moments');
  return { clips: clips.slice(0, maxClipsFor(settings)) };
}

module.exports = { findViralMomentsGroq, buildMomentsPrompt };
