// Offline test: prompt-building and fallback-order logic (no live API)
const { buildPrompt, validateClips, LENGTH_MAP } = require('../src/services/clipSelection');

let passed = 0;
let failed = 0;

function assert(condition, msg) {
  if (condition) { passed++; console.log(`  PASS: ${msg}`); }
  else { failed++; console.log(`  FAIL: ${msg}`); }
}

const transcript = "Hello world this is a test transcript about making money online and building a business.";
const duration = 120;
const settings = {
  clipCount: '3',
  clipLength: '30',
  contentFocus: 'business tips',
  spokenLanguage: 'en',
};

console.log('\n=== buildPrompt tests ===');

// Test that prompt contains settings-aware content
const prompt = buildPrompt(transcript, duration, settings);
assert(prompt.includes('business tips'), 'prompt includes contentFocus');
assert(prompt.includes('en'), 'prompt includes spokenLanguage');
assert(prompt.includes('exactly 3 clips'), 'prompt includes exact clip count');
assert(prompt.includes('20 to 30 seconds'), 'prompt includes clip length range for 30s');
assert(prompt.includes('Video duration: 120 seconds'), 'prompt includes duration');
assert(prompt.includes('Return ONLY valid JSON'), 'prompt asks for JSON only');
assert(prompt.includes('start and end must be valid numbers'), 'prompt has start/end rules');

// Test auto mode
const promptAuto = buildPrompt(transcript, duration, { clipCount: 'auto', clipLength: 'auto' });
assert(promptAuto.includes('3 to 5 clips'), 'auto mode uses 3-5 clips');
assert(promptAuto.includes('20 to 60 seconds'), 'auto mode uses 20-60 seconds');

console.log('\n=== validateClips tests ===');

// Test valid clips pass through
const validInput = { clips: [
  { start: 10, end: 25, title: 'Good clip', reason: 'viral moment', score: 87 },
  { start: 30, end: 55, title: 'Another clip', reason: 'also good', score: 92 },
] };
const result1 = validateClips(validInput, duration, settings);
assert(result1.clips.length === 2, 'valid clips pass through');
assert(result1.clips[0].title === 'Another clip', 'clips sorted by score desc (92 before 87)');
assert(result1.clips[0].score === 92, 'highest score first');

// Test title required (missing title should be filtered out)
const noTitleInput = { clips: [
  { start: 10, end: 25, title: '', reason: 'no title', score: 87 },
  { start: 30, end: 55, title: 'Has title', reason: 'good', score: 50 },
] };
const result2 = validateClips(noTitleInput, duration, settings);
assert(result2.clips.length === 1, 'clips with empty title are filtered out');
assert(result2.clips[0].title === 'Has title', 'only clip with title remains');

// Test duration clamping
const outOfRangeInput = { clips: [
  { start: 100, end: 200, title: 'Too long', reason: 'exceeds duration', score: 80 },
  { start: 10, end: 25, title: 'Good', reason: 'ok', score: 70 },
] };
const result3 = validateClips(outOfRangeInput, duration, settings);
assert(result3.clips.length === 1, 'clips exceeding duration are clamped/filtered');
assert(result3.clips[0].end <= duration, 'end clamped to duration');

// Test min/max length enforcement
const tooShortInput = { clips: [
  { start: 10, end: 12, title: 'Too short', reason: '2 seconds', score: 90 },
  { start: 10, end: 25, title: 'Good length', reason: '15 seconds', score: 70 },
] };
const result4 = validateClips(tooShortInput, duration, settings);
assert(result4.clips.length === 1, 'clips shorter than minLen are filtered out');

// Test max clips cap
const manyClipsInput = { clips: [
  { start: 0, end: 30, title: 'Clip 1', reason: 'r1', score: 90 },
  { start: 30, end: 60, title: 'Clip 2', reason: 'r2', score: 85 },
  { start: 60, end: 90, title: 'Clip 3', reason: 'r3', score: 80 },
  { start: 90, end: 120, title: 'Clip 4', reason: 'r4', score: 75 },
] };
const result5 = validateClips(manyClipsInput, duration, { ...settings, clipCount: '3' });
assert(result5.clips.length === 3, 'clips capped at maxClips (3)');

// Test invalid JSON / no clips
try {
  validateClips({ clips: [] }, duration, settings);
  assert(false, 'empty clips should throw');
} catch (e) {
  assert(true, 'empty clips throws error');
}

console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`);
process.exit(failed > 0 ? 1 : 0);
