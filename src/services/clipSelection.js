// Shared clip-moment selection logic used by Gemini, OpenRouter (DeepSeek, Kimi), Groq and Xkiro.
// All providers use the exact same settings-aware prompt and the same validation.
//
// Hard rules enforced here (not just asked for in the prompt):
// - Clips NEVER overlap: highest score wins, overlapping lower scores drop.
// - Count is capped at what physically fits: floor(duration / minLength).
//   e.g. 5 clips x 45s from a 60s video => max 1 clip, never 5 overlapping.
// - A non-standard numeric clipLength (e.g. 45) is an EXACT length.
// - Standard lengths (30/60/90) keep their target range here; the worker
//   then extends to the exact chosen length and re-checks overlap/bounds
//   via enforceClipConstraints before cutting.
const { fallbackMetadata, sanitizeMetadata } = require('./clipMetadata');

const LENGTH_MAP = {
  '30': '20-30',
  '60': '45-60',
  '90': '70-90',
};

function lengthSpec(settings = {}) {
  // clipLength is a TARGET unless clipLengthMode:'exact' — default 30 must
  // never force every clip to exactly 30.0s; lengths vary by speech/sentence.
  const exactMode = settings.clipLengthMode === 'exact';
  const range = settings.lengthRange;
  if (range && Number.isFinite(Number(range.min)) && Number.isFinite(Number(range.max))) {
    const min = Math.max(5, Number(range.min)); const max = Math.max(min, Number(range.max));
    return { min, max, exact: exactMode ? max : null, label: `${min}-${max}` };
  }
  const raw = String(settings.clipLength ?? '').trim().replace(/s$/i, '');
  if (!raw || raw === 'auto') return { min: 20, max: 60, exact: null, label: '20-60' };
  const n = Number(raw);
  if (Number.isFinite(n) && n >= 5 && n <= 600) {
    if (exactMode) return { min: n, max: n, exact: n, label: String(n) };
    if (LENGTH_MAP[raw]) { const [min, max] = LENGTH_MAP[raw].split('-').map(Number); return { min, max, exact: null, label: LENGTH_MAP[raw] }; }
    // Non-standard typed length (e.g. 45) is exact unless mode:'auto' explicit.
    if (settings.clipLengthMode === 'auto') return { min: Math.max(5, Math.round(n * 0.65)), max: n, exact: null, label: `${Math.max(5, Math.round(n * 0.65))}-${n}` };
    return { min: n, max: n, exact: n, label: String(n) };
  }
  return { min: 20, max: 60, exact: null, label: '20-60' };
}

// Minimum seconds one clip may occupy (validation floor). Exact lengths use
// the exact value; ranges allow the historical 5s tolerance under the target.
function minClipSeconds(settings = {}) {
  const spec = lengthSpec(settings);
  return spec.exact != null ? spec.exact : Math.max(5, spec.min - 5);
}

function requestedCount(settings = {}) {
  return /^\d+$/.test(String(settings.clipCount || '')) ? Number(settings.clipCount) : 5;
}

/** How many non-overlapping clips can physically fit in the video. */
function feasibleClipCount(duration, settings = {}) {
  const d = Number(duration);
  if (!Number.isFinite(d) || d <= 0) return 0;
  return Math.max(0, Math.floor(d / minClipSeconds(settings)));
}

function overlaps(a, b) {
  return a.start < b.end && b.start < a.end;
}

/** Greedy highest-score-first selection of mutually non-overlapping clips. */
function selectNonOverlapping(clips, cap) {
  const sorted = [...clips].sort((a, b) => (b.score || 0) - (a.score || 0) || a.start - b.start);
  const picked = [];
  for (const clip of sorted) {
    if (picked.length >= cap) break;
    if (picked.some((p) => overlaps(p, clip))) continue;
    picked.push(clip);
  }
  return picked;
}

function buildPrompt(transcript, duration, settings = {}) {
  const exactCount = /^\d+$/.test(String(settings.clipCount || ''));
  const count = exactCount ? String(settings.clipCount) : '3-5';
  const spec = lengthSpec(settings);
  const feasible = feasibleClipCount(duration, settings);
  const maxClips = Math.max(1, Math.min(requestedCount(settings), feasible || 1));
  const lengthText = spec.exact != null
    ? `exactly ${spec.exact} seconds long each (end - start = ${spec.exact})`
    : `${spec.min} to ${spec.max} seconds long`;

  const focus = settings.contentFocus
    ? `Prioritize moments related to: ${settings.contentFocus}.`
    : '';
  const language = settings.spokenLanguage && settings.spokenLanguage !== 'auto'
    ? `The spoken language of the video is ${settings.spokenLanguage}.`
    : '';

  return `
You are an expert video editor. Analyze this transcript and find
the most engaging, viral-worthy moments for short-form content.
${language}
Transcript: ${transcript}
Video duration: ${duration} seconds

Find ${count === '3-5' ? '3 to 5' : `exactly ${count}`} clips from this transcript, each ${lengthText}. ${focus}
Only ${feasible} non-overlapping clip(s) of this length can fit in ${duration} seconds, so return at most ${maxClips} clip(s) even if more were requested — never overlap clips to reach a count.

Return ONLY valid JSON with this exact structure, no other text:
{
  "clips": [
    {
      "start": 10.5,
      "end": 45.2,
      "title": "Short catchy title",
      "reason": "Why this moment is viral",
      "score": 87,
      "description": "1-2 sentence publish description for this clip",
      "hashtags": ["#shorts", "#viral"],
      "tags": ["keyword one", "keyword two"]
    }
  ]
}

Rules:
- start and end must be valid numbers within 0 and ${duration}
- end must always be greater than start
- clips must NOT overlap each other: no two clips may share any second of the video
- each clip must be ${spec.exact != null ? `exactly ${spec.exact}` : `between ${Math.max(5, spec.min - 5)} and ${spec.max}`} seconds long
- score is 0-100 representing viral potential (honest estimate, best clip highest)
- title <= 80 characters, description 1-2 sentences, 5-8 hashtags, 6-12 tags, based only on what is actually said
- return maximum ${maxClips} clips
`;
}

/**
 * Validate and normalize clips returned by any provider.
 * - Bounds-checked against duration, min/max (or exact) length enforced
 * - Highest-score non-overlapping selection, capped at the feasible count
 * - Metadata sanitized + deterministic fallback filled (never missing)
 * transcript (optional) only feeds the metadata fallback.
 */
function validateClips(parsed, duration, settings = {}, transcript = '') {
  const spec = lengthSpec(settings);
  const minLen = minClipSeconds(settings);
  const maxLen = spec.max;
  const cap = Math.min(requestedCount(settings), feasibleClipCount(duration, settings));
  if (cap < 1) throw new Error('Video is too short for the chosen clip length');

  const candidates = (Array.isArray(parsed?.clips) ? parsed.clips : [])
    .filter((clip) => clip && typeof clip === 'object'
      && Number.isFinite(Number(clip.start)) && Number.isFinite(Number(clip.end))
      && Number(clip.start) >= 0 && Number(clip.start) < duration
      && (spec.exact != null || Number(clip.end) <= duration)
      && String(clip.title || '').trim().length > 0)
    .map((clip) => {
      let start = Math.max(0, Math.min(Number(clip.start), duration));
      let end = Math.max(0, Math.min(Number(clip.end), duration));
      if (spec.exact != null) {
        // Honor the exact length: keep the chosen start, shift back only
        // when the exact window would run past the end of the video.
        start = Math.max(0, Math.min(start, duration - spec.exact));
        end = start + spec.exact;
      }
      const meta = sanitizeMetadata(clip);
      const base = {
        start: Math.round(start * 10) / 10,
        end: Math.round(end * 10) / 10,
        title: String(clip.title || '').trim().slice(0, 120),
        reason: typeof clip.reason === 'string' ? clip.reason.trim().slice(0, 500) : undefined,
        score: Number(clip.score) > 0 ? Math.max(1, Math.min(100, Number(clip.score))) : undefined,
        ...meta,
      };
      // Provider score/title win over metadata-agent fields in the same payload.
      base.title = String(clip.title || '').trim().slice(0, 120);
      base.score = Number(clip.score) > 0 ? Math.max(1, Math.min(100, Number(clip.score))) : undefined;
      return { ...base, ...fallbackMetadata(base, transcript), reason: base.reason };
    })
    .filter((clip) => clip.end > clip.start
      && (clip.end - clip.start) >= minLen - 0.05
      && (clip.end - clip.start) <= maxLen + 0.05);

  const picked = selectNonOverlapping(candidates, cap);
  if (picked.length === 0) throw new Error('No valid clips found in AI response');
  return { clips: picked };
}

/**
 * Worker-side re-check after exact count/length enforcement:
 * - exact chosen length applied (30/60/90 or any numeric), shifting the
 *   window back inside the video instead of running past the end
 * - bounds clamped, highest-score non-overlapping selection
 * - count capped at the feasible number for that exact length
 * Returns clips sorted by start time (cut order). Never fabricates clips.
 */
function enforceClipConstraints(moments, duration, settings = {}) {
  const spec = lengthSpec(settings);
  const exactLength = spec.exact != null ? spec.exact : null; // target lengths stay variable
  const minLen = exactLength != null ? exactLength : 5;
  const cap = Math.min(requestedCount(settings),
    exactLength != null ? Math.floor(duration / exactLength) : feasibleClipCount(duration, settings));
  if (cap < 1) return [];

  const normalized = (moments || [])
    .filter((m) => m && Number.isFinite(Number(m.start)) && Number.isFinite(Number(m.end)))
    .map((m) => {
      let start = Math.max(0, Math.min(Number(m.start), duration));
      let end = Math.max(0, Math.min(Number(m.end), duration));
      if (exactLength != null) {
        start = Math.max(0, Math.min(start, duration - exactLength));
        end = start + exactLength;
      }
      return { ...m, start: Math.round(start * 10) / 10, end: Math.round(end * 10) / 10,
        score: Number(m.score) > 0 ? Math.max(1, Math.min(100, Number(m.score))) : undefined };
    })
    .filter((m) => m.end - m.start >= minLen - 0.05 && m.start >= 0 && m.end <= duration + 0.05);

  return selectNonOverlapping(normalized, cap).sort((a, b) => a.start - b.start);
}

/** Snap clip ends/starts to nearby sentence/segment boundaries so clips end
 * where speech ends, not at a fixed second. segments: [{start,end,text}] */
function snapToSpeech(moments, segments = [], duration = Infinity) {
  if (!Array.isArray(segments) || !segments.length) return moments;
  const ends = segments.map((s) => Number(s.end)).filter(Number.isFinite);
  const starts = segments.map((s) => Number(s.start)).filter(Number.isFinite);
  const nearest = (v, list, tol) => list.reduce((best, x) => (Math.abs(x - v) <= tol && (best == null || Math.abs(x - v) < Math.abs(best - v)) ? x : best), null);
  return moments.map((m) => {
    const end = nearest(m.end, ends, 4); const start = nearest(m.start, starts, 2.5);
    const s2 = start != null && start < m.end - 5 ? start : m.start;
    const e2 = end != null && end > s2 + 5 && end <= duration ? end : m.end;
    return { ...m, start: Math.round(s2 * 10) / 10, end: Math.round(e2 * 10) / 10 };
  });
}

/**
 * Non-overlapping evenly spaced fallback (all AI providers failed).
 * Count is capped at what fits; clips are spread across the video with
 * gaps, never overlapping. 5 x 45s from 60s => exactly 1 clip.
 */
function evenlySpacedClips(duration, length = 45, max = 5) {
  const len = Math.max(1, Math.min(Number(length) || 45, duration));
  const cap = Math.min(Math.max(1, max), Math.floor(duration / len));
  if (cap < 1) return [{ start: 0, end: Math.round(duration * 10) / 10 }];
  if (cap === 1) return [{ start: 0, end: Math.round(len * 10) / 10 }];
  const gap = (duration - cap * len) / (cap - 1);
  return Array.from({ length: cap }, (_, i) => {
    const start = Math.round(i * (len + gap) * 10) / 10;
    return { start, end: Math.round(Math.min(duration, start + len) * 10) / 10 };
  });
}

module.exports = {
  buildPrompt, validateClips, LENGTH_MAP, lengthSpec, minClipSeconds,
  feasibleClipCount, selectNonOverlapping, enforceClipConstraints, evenlySpacedClips, snapToSpeech,
};
