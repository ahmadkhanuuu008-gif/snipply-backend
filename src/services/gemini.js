const { GoogleGenerativeAI } = require('@google/generative-ai');

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

// Clip length → seconds range the AI should target
const LENGTH_MAP = {
  '30': '20-30',
  '60': '45-60',
  '90': '70-90',
};

// Build the moment-finding prompt from Clip Settings
function buildPrompt(transcript, duration, settings = {}) {
  const count = settings.clipCount && settings.clipCount !== 'auto'
    ? String(settings.clipCount)
    : '3-5';
  const lengthRange = !settings.clipLength || settings.clipLength === 'auto'
    ? '20-60'
    : (LENGTH_MAP[String(settings.clipLength)] || '20-60');
  const [rangeMin, rangeMax] = lengthRange.split('-').map(Number);

  const focus = settings.contentFocus
    ? `Prioritize moments related to: ${settings.contentFocus}.`
    : '';
  const language = settings.spokenLanguage && settings.spokenLanguage !== 'auto'
    ? `The spoken language of the video is ${settings.spokenLanguage}.`
    : '';
  const maxClips = /^\d+$/.test(count) ? Number(count) : 5;

  return `
You are an expert video editor. Analyze this transcript and find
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

async function findViralMoments(transcript, duration, settings = {}) {
  const model = genAI.getGenerativeModel({ model: 'gemini-1.5-flash' });

  const prompt = buildPrompt(transcript, duration, settings);

  const result = await model.generateContent(prompt);
  const raw = result.response.text();
  // Strip markdown code fences if present
  const text = raw.replace(/```(?:json)?/gi, '').trim();

  // Validate and parse JSON
  const match = text.match(/\{[\s\S]*\}/);
  const parsed = JSON.parse(match ? match[0] : text);

  // Clip length bounds (with slack) derived from settings
  const lengthRange = !settings.clipLength || settings.clipLength === 'auto'
    ? '20-60'
    : (LENGTH_MAP[String(settings.clipLength)] || '20-60');
  const [rangeMin, rangeMax] = lengthRange.split('-').map(Number);
  const minLen = Math.max(5, rangeMin - 5);
  const maxLen = rangeMax + 15;
  const maxClips = /^\d+$/.test(String(settings.clipCount || '')) ? Number(settings.clipCount) : 5;

  // Validate timestamps
  const validClips = parsed.clips.filter(clip =>
    typeof clip.start === 'number' &&
    typeof clip.end === 'number' &&
    clip.start >= 0 &&
    clip.end <= duration &&
    clip.end > clip.start &&
    (clip.end - clip.start) >= minLen &&
    (clip.end - clip.start) <= maxLen
  );

  if (validClips.length === 0) {
    throw new Error('No valid clips found in AI response');
  }

  return { clips: validClips.slice(0, maxClips) };
}

module.exports = { findViralMoments, buildPrompt };
