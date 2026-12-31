// Regression tests for the Groq 413 fix: large WAV audio must be
// compressed/chunked under the upload limit and timestamps re-offset.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const {
  transcribeAudio, planChunks, mergeTranscriptions, MAX_UPLOAD_BYTES,
} = require('../src/services/whisper');

test('planChunks splits only past the chunk cap', () => {
  assert.deepStrictEqual(planChunks(600), [0]);
  assert.deepStrictEqual(planChunks(45 * 60), [0]);
  assert.deepStrictEqual(planChunks(100 * 60), [0, 2700, 5400]);
  assert.deepStrictEqual(planChunks(null), [0]);
});

test('mergeTranscriptions offsets words and segments', () => {
  const merged = mergeTranscriptions([
    { offsetSeconds: 0, result: { text: 'hello', language: 'en', duration: 10, words: [{ word: 'hello', start: 1, end: 2 }], segments: [{ id: 0, start: 1, end: 2, text: 'hello' }] } },
    { offsetSeconds: 2700, result: { text: 'world', duration: 5, words: [{ word: 'world', start: 3, end: 4 }], segments: [{ id: 0, start: 3, end: 4, text: 'world' }] } },
  ]);
  assert.strictEqual(merged.text, 'hello world');
  assert.strictEqual(merged.words[1].start, 2703);
  assert.strictEqual(merged.segments[1].id, 1);
  assert.strictEqual(merged.segments[1].end, 2704);
  assert.strictEqual(merged.duration, 2705);
});

test('large WAV is compressed under the limit before upload', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whisper-test-'));
  const wav = path.join(dir, 'audio.wav');
  // 15 minutes of 16k mono WAV ~= 28.8 MB: previously a guaranteed 413.
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=900',
    '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-y', wav]);
  assert.ok(fs.statSync(wav).size > 25 * 1024 * 1024, 'fixture must exceed Groq limit');

  const uploadedSizes = [];
  const fakeClient = {
    audio: { transcriptions: { create: async (params) => {
      uploadedSizes.push(fs.statSync(params.file.path).size);
      for await (const _ of params.file) { /* consume like the real SDK */ }
      return { text: 'hi', language: 'en', duration: 900, words: [{ word: 'hi', start: 1, end: 2 }], segments: [{ id: 0, start: 1, end: 2, text: 'hi' }] };
    } } },
  };
  const result = await transcribeAudio(wav, { client: fakeClient });
  assert.strictEqual(uploadedSizes.length, 1);
  assert.ok(uploadedSizes[0] < MAX_UPLOAD_BYTES, `uploaded ${uploadedSizes[0]} bytes`);
  assert.strictEqual(result.text, 'hi');
  fs.rmSync(dir, { recursive: true, force: true });
});
