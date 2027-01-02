// Ahmad model-routing list: every feature mapped, FFmpeg/Browser Whisper
// kept, metadata scores varied (never constant 70), captions present.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MODEL_ROUTING, routingSummary, categorizeContent, moderateText,
  thumbnailTextFallback, correctSubtitleText } = require('../src/services/modelRouting');
const { jobModels } = require('../src/services/xkiro');
const { fallbackMetadata, enrichClipMetadata } = require('../src/services/clipMetadata');

const expected = ['clipTitle','viralHooks','socialCaptions','hashtags','clipDescriptions',
  'categorization','summarization','timestampSelection','videoUnderstanding',
  'audioUnderstanding','subtitleCorrection','translation','chatbotSupport',
  'moderation','thumbnailText'];
for (const f of expected) assert.ok(MODEL_ROUTING[f], `missing routing ${f}`);
assert.strictEqual(MODEL_ROUTING.timestampSelection.priority, 'Very high');
assert.strictEqual(MODEL_ROUTING.cutAndRender.job, 'ffmpeg');
assert.strictEqual(MODEL_ROUTING.transcription.job, 'browser-whisper');
assert.strictEqual(MODEL_ROUTING.audioUnderstanding.job, 'browser-whisper');
// Every AI lane resolves to existing free models, even after promo expiry.
for (const f of expected) {
  const job = MODEL_ROUTING[f].job;
  if (job === 'browser-whisper') continue;
  assert.ok(jobModels(job, new Date('2027-02-01')).primary.length, `no model for ${f}`);
}
assert.ok(routingSummary().clipTitle.models.length);

assert.strictEqual(categorizeContent('grow your business and money'), 'Business & Money');
assert.strictEqual(moderateText('free money crypto giveaway').flagged, true);
assert.strictEqual(moderateText('normal clip about cooking').flagged, false);
assert.ok(thumbnailTextFallback('The secret to making money online').length <= 32);
assert.strictEqual(correctSubtitleText('hello ,i am here .ok'), 'hello, I am here. ok');

const clips = [
  { title: 'Secret money mistake', start: 0, end: 30 },
  { title: 'Cooking pasta at home', start: 40, end: 58 },
  { title: 'Why discipline beats motivation?', start: 70, end: 115 },
];
const snips = [
  'the secret money mistake nobody tells you about business profit',
  'boil water add salt cook pasta ten minutes taste',
  'why discipline beats motivation every single day focus habit goal success',
];
const metas = clips.map((c, i) => fallbackMetadata(c, snips[i]));
assert.ok(new Set(metas.map((m) => m.score)).size > 1, 'scores must vary');
for (const m of metas) {
  assert.ok(m.title && m.description && m.hashtags.length >= 3 && m.tags.length >= 3);
  assert.ok(m.category && m.summary && m.socialCaption && m.thumbnailText);
}
(async () => {
  // AI returning constant 70 for every clip must be rejected.
  const enriched = await enrichClipMetadata(clips, snips, {
    xkiroJobImpl: async (job) => {
      assert.strictEqual(job, 'clipTitle');
      return { out: clips.map((c) => ({ title: c.title, score: 70, description: 'd',
        hashtags: ['#a', '#b', '#c'], tags: ['x', 'y', 'z'] })) };
    },
  });
  assert.ok(new Set(enriched.map((c) => c.score)).size > 1, 'constant 70 rejected');

  // Captions present: ASS built from Browser Whisper-style word timestamps.
  const { buildAssFile } = require('../src/services/captions');
  const words = 'hello this is a test caption'.split(' ')
    .map((word, i) => ({ word, start: i * 0.5, end: i * 0.5 + 0.45 }));
  const assPath = path.join(os.tmpdir(), `snipply-routing-${Date.now()}.ass`);
  const ok = buildAssFile(assPath, { words, text: words.map((w) => w.word).join(' ') },
    0, 4, { captionStyle: 'Simple', aspectRatio: '9:16' });
  assert.ok(ok, 'ASS file built');
  const ass = fs.readFileSync(assPath, 'utf8');
  assert.ok(/Dialogue:/.test(ass) && /hello/i.test(ass), 'caption events present');
  fs.unlinkSync(assPath);
  console.log('modelRouting tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
