// Backend E2E fixes: clip overlap/feasibility, per-clip metadata, caption
// ASS events, settings/export mapping, Zernio purpose keys, project cleanup.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { buildPrompt, validateClips, enforceClipConstraints, evenlySpacedClips, feasibleClipCount } =
  require('../src/services/clipSelection');
const { fallbackMetadata, sanitizeMetadata, enrichClipMetadata, mergeClipMetadata } =
  require('../src/services/clipMetadata');
const { validateSettings } = require('../src/services/settingsSchema');
const { getAspectDimensions, reframeFilter, normalizeExportSize } = require('../src/services/ffmpeg');
const { buildAssFile, wordsFromSegments } = require('../src/services/captions');
const zernio = require('../src/services/zernioKey');
const { canDeleteVideo, isStaleVideo, deletableStorageKeys } = require('../src/services/projects');

const noOverlap = (clips) => {
  const sorted = [...clips].sort((a, b) => a.start - b.start);
  return sorted.every((c, i) => i === 0 || c.start >= sorted[i - 1].end);
};

// ── 1. Clip overlap / feasibility ────────────────────────────────────────────
test('5 clips x 45s from a 60s video yields max 1 non-overlapping clip', () => {
  const clips = Array.from({ length: 5 }, (_, i) => ({
    start: i * 5, end: i * 5 + 45, title: `Clip ${i}`, score: 90 - i,
  }));
  const { clips: picked } = validateClips({ clips }, 60, { clipCount: '5', clipLength: '45' });
  assert.equal(picked.length, 1);
  assert.equal(picked[0].score, 90); // highest score wins
  assert.equal(picked[0].end - picked[0].start, 45); // exact length honored
  assert.equal(feasibleClipCount(60, { clipLength: '45' }), 1);
  assert.deepEqual(evenlySpacedClips(60, 45, 5), [{ start: 0, end: 45 }]);
  assert.equal(enforceClipConstraints(clips, 60, { clipCount: '5', clipLength: '45' }).length, 1);
});

test('validateClips drops overlapping lower-score clips, keeps touching ones', () => {
  const { clips } = validateClips({ clips: [
    { start: 0, end: 30, title: 'A', score: 80 },
    { start: 10, end: 40, title: 'B overlaps A', score: 70 },
    { start: 30, end: 60, title: 'C touches A', score: 60 },
  ] }, 120, { clipCount: '5', clipLength: '30' });
  assert.deepEqual(clips.map((c) => c.title), ['A', 'C touches A']);
  assert.ok(noOverlap(clips));
});

test('worker re-check: target 30 stays variable, never all exactly 30, no overlap', () => {
  const moments = [
    { start: 0, end: 25, title: 'A', score: 90 },
    { start: 20, end: 45, title: 'B', score: 80 },
    { start: 60, end: 88, title: 'C', score: 70 },
  ];
  const out = enforceClipConstraints(moments, 120, { clipCount: '5', clipLength: '30' });
  assert.ok(noOverlap(out));
  assert.ok(out.every((c) => c.end - c.start >= 15 && c.end - c.start <= 30));
  assert.ok(new Set(out.map((c) => c.end - c.start)).size > 1 || out.length < 2);
  assert.ok(out.every((c) => c.start >= 0 && c.end <= 120));
});

test('prompt forbids overlap and caps count at feasible', () => {
  const prompt = buildPrompt('hello world', 60, { clipCount: '5', clipLength: '45' });
  assert.match(prompt, /must NOT overlap/);
  assert.match(prompt, /return maximum 1 clips/);
  assert.match(prompt, /"description"/);
  assert.match(prompt, /"hashtags"/);
  assert.match(prompt, /"tags"/);
});

test('evenly spaced fallback never overlaps', () => {
  for (const [duration, length, max] of [[600, 45, 5], [90, 30, 5], [61, 60, 3], [3600, 90, 10]]) {
    const clips = evenlySpacedClips(duration, length, max);
    assert.ok(noOverlap(clips), `${duration}/${length}/${max}`);
    assert.ok(clips.length <= Math.floor(duration / length));
  }
});

// ── 2. Per-clip metadata ─────────────────────────────────────────────────────
test('metadata fallback fills description/hashtags/tags deterministically', () => {
  const meta = fallbackMetadata(
    { title: 'How I grew my business fast', reason: 'Strong hook about business growth', score: 88 },
    'growing a business takes focus and daily work on marketing',
  );
  assert.equal(meta.score, 88);
  assert.ok(meta.description.length > 10);
  assert.ok(meta.hashtags.length >= 3 && meta.hashtags.every((h) => h.startsWith('#')));
  assert.ok(meta.tags.length >= 3);
  const again = fallbackMetadata({ title: 'How I grew my business fast', reason: 'Strong hook about business growth', score: 88 },
    'growing a business takes focus and daily work on marketing');
  assert.deepEqual(meta, again);
});

test('metadata sanitize strips junk and caps counts', () => {
  const meta = sanitizeMetadata({
    title: '  Hi\nthere  ', score: 250, description: 'x'.repeat(900),
    hashtags: ['#Shorts', 'shorts', '#viral!', 'a', ...Array.from({ length: 20 }, (_, i) => `#tag${i}`)],
    tags: ['Business', 'business', '#Growth', ''],
  });
  assert.equal(meta.title, 'Hi there');
  assert.equal(meta.score, 100);
  assert.equal(meta.description.length, 500);
  assert.ok(meta.hashtags.length <= 8);
  assert.deepEqual(meta.tags, ['business', 'growth']);
});

test('validateClips attaches metadata to every clip', () => {
  const { clips } = validateClips({ clips: [
    { start: 0, end: 30, title: 'Money lesson', score: 91, description: 'A lesson.', hashtags: ['#money'], tags: ['money'] },
    { start: 40, end: 70, title: 'Second moment', score: 80 },
  ] }, 120, { clipCount: '5', clipLength: '30' }, 'money lesson transcript words here');
  for (const clip of clips) {
    assert.ok(clip.description && clip.hashtags.length >= 3 && clip.tags.length >= 3, clip.title);
  }
  assert.equal(clips[0].description, 'A lesson.');
});

test('metadata enrichment merges agent output, failure keeps fallback', async () => {
  const clips = [{ start: 0, end: 30, title: 'Raw title', score: 77 }];
  const enriched = await enrichClipMetadata(clips, ['some spoken words about focus'], {
    xkiroJobImpl: async (job, messages, { validate }) => {
      assert.equal(job, 'clipTitle');
      const out = validate(JSON.stringify({ clips: [{
        title: 'Agent title', score: 83, description: 'Agent description.',
        hashtags: ['#focus', '#shorts'], tags: ['focus', 'habits'],
      }] }));
      return { out, model: 'test' };
    },
  });
  assert.equal(enriched[0].title, 'Agent title');
  assert.equal(enriched[0].description, 'Agent description.');
  assert.ok(enriched[0].hashtags.length >= 3);

  const fallback = await enrichClipMetadata(clips, ['words'], {
    xkiroJobImpl: async () => { throw new Error('provider down'); },
  });
  assert.equal(fallback[0].title, 'Raw title');
  assert.ok(fallback[0].description && fallback[0].hashtags.length >= 3);
});

test('mergeClipMetadata prefers columns, falls back to stored settings metadata', () => {
  const stored = { description: 'Stored desc', hashtags: ['#stored'], tags: ['stored'], score: 66 };
  const fromStored = mergeClipMetadata({ id: '1', title: 'T', virality_score: 70 }, stored);
  assert.equal(fromStored.description, 'Stored desc');
  assert.deepEqual(fromStored.hashtags, ['#stored']);
  const fromColumns = mergeClipMetadata(
    { id: '1', title: 'T', description: 'Column desc', hashtags: ['#col'], tags: ['col'] }, stored);
  assert.equal(fromColumns.description, 'Column desc');
  assert.deepEqual(fromColumns.tags, ['col']);
});

// ── 3. Burned captions ───────────────────────────────────────────────────────
test('segment-only transcript still produces ASS caption events', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snipply-ass-'));
  try {
    const out = path.join(dir, 'caps.ass');
    const result = buildAssFile(out,
      { segments: [{ start: 0, end: 3, text: 'hello brave new world' }] },
      0, 3, { captionStyle: 'Risk Taker', captionSize: 5, captionOpacity: 5 });
    assert.equal(result, out);
    const ass = fs.readFileSync(out, 'utf8');
    assert.match(ass, /Dialogue:/);
    assert.match(ass, /HELLO|hello/i);
    // Visibility floor: opacity 5 -> rendered at 60% (alpha &H66)
    assert.match(ass, /&H66/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('no words and no segments means no ASS file (caller fails clearly)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snipply-ass-'));
  try {
    assert.equal(buildAssFile(path.join(dir, 'x.ass'), { words: [], segments: [] }, 0, 5, {}), null);
    assert.equal(buildAssFile(path.join(dir, 'y.ass'),
      { words: [{ word: 'late', start: 100, end: 101 }] }, 0, 5, {}), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('wordsFromSegments spreads words across the segment', () => {
  const words = wordsFromSegments([{ start: 10, end: 13, text: 'one two three' }]);
  assert.equal(words.length, 3);
  assert.equal(words[0].start, 10);
  assert.equal(words[2].end, 13);
});

// ── 4. Settings / export ─────────────────────────────────────────────────────
test('settings preserve sourceClipId/workflow and normalize export size', () => {
  const { ok, settings } = validateSettings({
    workflow: 'auto-edit', sourceClipId: 'abc-123', exportSize: '720p',
    clipLength: '45', clipCount: '5', aspectRatio: '9:16',
  });
  assert.ok(ok);
  assert.equal(settings.workflow, 'auto-edit');
  assert.equal(settings.sourceClipId, 'abc-123');
  assert.equal(settings.exportSize, '720');
  assert.equal(settings.clipLength, '45');
  assert.equal(validateSettings({ exportSize: 'auto' }).settings.exportSize, 'auto');
  assert.equal(validateSettings({ clipCount: '99' }).ok, false);
  assert.equal(validateSettings({ exportSize: '999' }).ok, false);
});

test('export size mapping for every aspect class', () => {
  assert.deepEqual(getAspectDimensions('9:16', '1080'), { w: 1080, h: 1920 });
  assert.deepEqual(getAspectDimensions('9:16', '720'), { w: 720, h: 1280 });
  assert.deepEqual(getAspectDimensions('9:16', '480'), { w: 480, h: 854 });
  assert.deepEqual(getAspectDimensions('9:16', '360'), { w: 360, h: 640 });
  assert.deepEqual(getAspectDimensions('16:9', '720'), { w: 1280, h: 720 });
  assert.deepEqual(getAspectDimensions('1:1', '480'), { w: 480, h: 480 });
  assert.equal(normalizeExportSize('720p'), '720');
  assert.equal(normalizeExportSize('auto'), '1080');
});

test('reframe is crop-to-fill, never letterbox pad', () => {
  const filter = reframeFilter(720, 1280);
  assert.match(filter, /force_original_aspect_ratio=increase/);
  assert.match(filter, /crop=720:1280/);
  assert.doesNotMatch(filter, /pad=/);
});

// ── 5. Projects ──────────────────────────────────────────────────────────────
test('delete blocks active jobs unless stale; stale marking rules', () => {
  const now = Date.now();
  const active = { status: 'transcribing', created_at: new Date(now - 60000).toISOString() };
  assert.equal(canDeleteVideo(active, now).ok, false);
  const staleActive = { status: 'transcribing', created_at: new Date(now - 7 * 3600e3).toISOString() };
  assert.equal(isStaleVideo(staleActive, now), true);
  assert.equal(canDeleteVideo(staleActive, now).ok, true);
  assert.equal(canDeleteVideo({ status: 'completed', created_at: new Date(now).toISOString() }, now).ok, true);
  assert.equal(isStaleVideo({ status: 'draft', created_at: new Date(now - 15 * 86400e3).toISOString() }, now), true);
  assert.equal(isStaleVideo({ status: 'draft', created_at: new Date(now - 86400e3).toISOString() }, now), false);
});

test('deletable keys never include reused library clip source or referenced files', () => {
  const video = { file_key: 'clips/u/v/clip-1.mp4', settings: { sourceClipId: 'c1' } };
  const clips = [{ file_key: 'clips/u/v2/clip-9.mp4' }, { file_key: 'clips/u/shared.mp4' }];
  const keys = deletableStorageKeys(video, clips, new Set(['clips/u/shared.mp4']));
  assert.deepEqual(keys, ['clips/u/v2/clip-9.mp4']);
  const upload = { file_key: 'uploads/u/raw.mp4', settings: {} };
  assert.deepEqual(deletableStorageKeys(upload, []).sort(), ['uploads/u/raw.mp4']);
});

// ── 6. Zernio separate purpose keys ──────────────────────────────────────────
test('plain legacy key counts as all purposes', () => {
  const status = zernio.zernioKeyStatus('zk_plain_1234');
  for (const purpose of zernio.PURPOSES) {
    assert.equal(status[purpose].connected, true);
    assert.equal(status[purpose].keyHint, '…1234');
  }
  assert.equal(zernio.resolvePurposeKey('zk_plain_1234', 'scheduler'), 'zk_plain_1234');
});

test('legacy {posting,analytics} pair keeps scheduler working via posting', () => {
  const stored = JSON.stringify({ posting: 'zk_post_1111', analytics: 'zk_ana_2222' });
  assert.equal(zernio.resolvePurposeKey(stored, 'posting'), 'zk_post_1111');
  assert.equal(zernio.resolvePurposeKey(stored, 'analytics'), 'zk_ana_2222');
  assert.equal(zernio.resolvePurposeKey(stored, 'scheduler'), 'zk_post_1111');
});

test('saving one purpose preserves the others (plain materializes)', () => {
  const stored = zernio.setPurposeKey('zk_plain_1234', 'posting', 'zk_newpost_9999');
  assert.equal(zernio.resolvePurposeKey(stored, 'posting'), 'zk_newpost_9999');
  assert.equal(zernio.resolvePurposeKey(stored, 'scheduler'), 'zk_plain_1234');
  assert.equal(zernio.resolvePurposeKey(stored, 'analytics'), 'zk_plain_1234');

  const stored2 = zernio.setPurposeKey(stored, 'analytics', 'zk_newana_8888');
  assert.equal(zernio.resolvePurposeKey(stored2, 'posting'), 'zk_newpost_9999');
  assert.equal(zernio.resolvePurposeKey(stored2, 'analytics'), 'zk_newana_8888');
});

test('deleting one purpose removes only that purpose', () => {
  let stored = zernio.setPurposeKey(null, 'posting', 'zk_post_1111');
  stored = zernio.setPurposeKey(stored, 'scheduler', 'zk_sched_2222');
  stored = zernio.setPurposeKey(stored, 'analytics', 'zk_ana_3333');
  const after = zernio.removePurposeKey(stored, 'scheduler');
  assert.equal(zernio.resolvePurposeKey(after, 'scheduler'), null);
  assert.equal(zernio.resolvePurposeKey(after, 'posting'), 'zk_post_1111');
  assert.equal(zernio.resolvePurposeKey(after, 'analytics'), 'zk_ana_3333');
  const status = zernio.zernioKeyStatus(after);
  assert.equal(status.scheduler.connected, false);
  assert.equal(status.posting.connected, true);
  // Removing the last remaining purpose clears the row entirely.
  assert.equal(zernio.removePurposeKey(zernio.setPurposeKey(null, 'posting', 'zk_only_1111'), 'posting'), null);
});

test('new-format missing purpose resolves null and message names it', () => {
  const stored = JSON.stringify({ posting: 'zk_post_1111', scheduler: null, analytics: null });
  assert.equal(zernio.resolvePurposeKey(stored, 'analytics'), null);
  assert.match(zernio.missingPurposeMessage('analytics'), /analytics/);
  assert.throws(() => zernio.setPurposeKey(null, 'bogus', 'zk_x'), /purpose must be one of/);
});

test('urgent: scores vary, no constant 70/50 default; caption style honored', () => {
  const { signalScore, fallbackMetadata } = require('../src/services/clipMetadata');
  const a = signalScore({ title: 'Why nobody tells you this money secret?', start: 0, end: 34 }, 'Why does nobody tell you this? 3 mistakes cost you $1000. Remember this truth.');
  const b = signalScore({ title: 'Some talking', start: 0, end: 22 }, 'um so yeah then we went there and stuff happened');
  assert.notEqual(a, b); assert.ok(a > b);
  assert.notEqual(fallbackMetadata({ title: 'Hello world today' }, 'hello world today we talk').score, 70);
  const { validateSettings } = require('../src/services/settingsSchema');
  assert.equal(validateSettings({ captionStyle: 'Blueberry' }).settings.captionStyle, 'Blueberry');
  assert.equal(validateSettings({ captionStyle: 'Real Shamani' }).settings.captionStyle, 'Real Shamani');
  const { snapToSpeech } = require('../src/services/clipSelection');
  const snapped = snapToSpeech([{ start: 1, end: 29 }], [{ start: 0, end: 12.4 }, { start: 12.4, end: 26.8 }], 120);
  assert.equal(snapped[0].end, 26.8);
});
