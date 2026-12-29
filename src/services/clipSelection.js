// Shared clip-moment selection logic used by Gemini, OpenRouter (DeepSeek, Kimi), and Groq fallbacks.
// All providers use the exact same settings-aware prompt and the same validation.

// Clip length → seconds range the AI should target
const LENGTH_MAP = {
  '30': '20-30',
  '60': '45-60',
  '90': '70-90',
};

// Build the moment-finding prompt from Clip Settings (identical for every provider)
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

// Validate and normalize clips returned by any provider.
// - Clamps timestamps to [0, duration]
// - Requires valid start/end numbers and non-empty title
// - Enforces min/max clip length from settings
// - Sorts by score descending
// - Caps at maxClips
function validateClips(parsed, duration, settings = {}) {
  const lengthRange = !settings.clipLength || settings.clipLength === 'auto'
    ? '20-60'
    : (LENGTH_MAP[String(settings.clipLength)] || '20-60');
  const [rangeMin, rangeMax] = lengthRange.split('-').map(Number);
  const minLen = Math.max(5, rangeMin - 5);
  const maxLen = rangeMax + 15;
  const maxClips = /^\d+$/.test(String(settings.clipCount || '')) ? Number(settings.clipCount) : 5;

  const validClips = (Array.isArray(parsed.clips) ? parsed.clips : [])
    .filter(clip =>
      typeof clip.start === 'number' &&
      typeof clip.end === 'number' &&
      !isNaN(clip.start) &&
      !isNaN(clip.end) &&
      clip.start >= 0 &&
      clip.end <= duration &&
      clip.end > clip.start &&
      (clip.end - clip.start) >= minLen &&
      (clip.end - clip.start) <= maxLen &&
      String(clip.title || '').trim().length > 0 // title required
    )
    .map(clip => ({
      start: Math.max(0, Math.min(Number(clip.start), duration)),
      end: Math.min(Math.max(Number(clip.end), Number(clip.start) + 1), duration),
      title: String(clip.title || '').trim().slice(0, 120),
      reason: typeof clip.reason === 'string' ? clip.reason.trim().slice(0, 500) : undefined,
      score: Math.max(0, Math.min(100, Number(clip.score) || 75)),
    }))
    .sort((a, b) => (b.score || 0) - (a.score || 0));

  if (validClips.length === 0) {
    throw new Error('No valid clips found in AI response');
  }

  return { clips: validClips.slice(0, maxClips) };
}

module.exports = { buildPrompt, validateClips, LENGTH_MAP };
