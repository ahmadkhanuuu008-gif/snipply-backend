const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { sanitizeBrowserTranscript } = require('../src/services/browserTranscript');
const { validateSettings } = require('../src/services/settingsSchema');

const words = [
  { word: 'Hello', start: 0.1, end: 0.5 },
  { word: 'world', start: 0.6, end: 1.0 },
  { word: 'again', start: 2.5, end: 3.0 },
];

test('valid browser transcript is accepted with segments', () => {
  const t = sanitizeBrowserTranscript({ words, language: 'en' }, 60);
  assert.equal(t.source, 'browser-whisper');
  assert.equal(t.text, 'Hello world again');
  assert.equal(t.segments.length, 2);
});

test('malformed / mismatched transcript returns null (Groq fallback)', () => {
  assert.equal(sanitizeBrowserTranscript(null, 60), null);
  assert.equal(sanitizeBrowserTranscript({ words: words.slice(0, 2) }, 60), null);
  assert.equal(sanitizeBrowserTranscript({ words }, 0.5), null); // beyond duration
  assert.equal(sanitizeBrowserTranscript({ words: [{ word: 'x', start: 'no', end: 1 }] }, 60), null);
});

test('settings schema carries sanitized browserTranscript', () => {
  const v = validateSettings({ browserTranscript: { words } });
  assert.equal(v.ok, true);
  assert.equal(v.settings.browserTranscript.words.length, 3);
  const bad = validateSettings({ browserTranscript: { words: 'junk' } });
  assert.equal(bad.settings.browserTranscript, null);
});

test('thumbnail route has no shared SenseNova fallback', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/routes/thumbnails.js'), 'utf8');
  assert.doesNotMatch(src, /sensenova|xkiroImage|shared free pool/i);
});

test('worker prefers browser transcript, Groq is fallback', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/workers/videoWorker.js'), 'utf8');
  const browserAt = src.indexOf('sanitizeBrowserTranscript(settings.browserTranscript');
  const groqAt = src.indexOf('transcribeAudio(audioPath');
  assert.ok(browserAt > -1 && groqAt > browserAt);
});
