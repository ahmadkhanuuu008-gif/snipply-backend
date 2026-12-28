// Groq LLM fallback for finding viral moments (used if Gemini fails)
const Groq = require('groq-sdk');

const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

async function findViralMomentsGroq(transcript, duration, settings = {}) {
  const model = process.env.GROQ_MOMENTS_MODEL || 'llama-3.3-70b-versatile';
  const contentFocus = String(settings.contentFocus || '').trim();
  const clipCount = /^\d+$/.test(String(settings.clipCount || '')) ? Number(settings.clipCount) : 5;
  const clipLength = String(settings.clipLength || 'auto');
  const focusLine = contentFocus
    ? `\nUSER'S CONTENT FOCUS (prioritize moments matching this): ${contentFocus.slice(0, 500)}`
    : '';
  const lengthLine = clipLength !== 'auto'
    ? `\nEach clip must be exactly ${clipLength} seconds long.`
    : '';
  const prompt = `
You are an expert short-form video editor. From this transcript of a ${Math.round(duration)}s video,
pick the ${clipCount} most engaging, viral-worthy moments (20-90 seconds each).${focusLine}${lengthLine}

TRANSCRIPT (may be empty):
${(transcript || '(no transcript available)').slice(0, 12000)}

Return ONLY a JSON object like:
{"clips":[{"start":5,"end":40,"title":"Catchy title","reason":"why it works","score":88}]}

Rules:
- 0 <= start < end <= ${duration}
- each clip 20-90s long (if video is shorter, clip can be the whole video)
- score: 0-100
- max ${clipCount} clips${contentFocus ? '\n- strongly prioritize moments that match the content focus above' : ''}
`;

  const completion = await groq.chat.completions.create({
    model,
    messages: [
      { role: 'user', content: prompt },
    ],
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
    .map((c) => ({ ...c, start: Math.max(0, Math.min(c.start, Math.max(0, duration - 5))), end: Math.min(c.end, duration) }))
    .filter((c) => c.end > c.start);

  if (clips.length === 0) throw new Error('No clips from Groq moments');
  return { clips: clips.slice(0, clipCount) };
}

module.exports = { findViralMomentsGroq };
