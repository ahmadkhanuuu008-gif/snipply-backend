const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { clipProgress } = require('../src/services/clipProgress');
const { buildAssFile } = require('../src/services/captions');
const { renderExtras } = require('../src/services/renderExtras');

test('progress reflects completed pipeline stages', () => {
  assert.equal(clipProgress('queued').percent, 0);
  assert.equal(clipProgress('finding_moments').percent, 40);
  assert.equal(clipProgress('finishing').percent, 80);
  assert.equal(clipProgress('completed').percent, 100);
  assert.equal(clipProgress('failed').percent, null);
});

test('caption placement is written into ASS events', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snipply-caption-test-'));
  try {
    const output = path.join(dir, 'captions.ass');
    buildAssFile(output, { words: [{ word: 'Hello', start: 0, end: 1 }] }, 0, 1, {
      aspectRatio: '9:16', captionStyle: 'Blueberry', captionPosition: { x: 0.5, y: 0.75 },
    });
    const slash = String.fromCharCode(92);
    const ass = fs.readFileSync(output, 'utf8'); assert.ok(ass.includes('Dialogue:')); assert.ok(ass.includes(slash + 'pos(540,'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
test('optional looks, text and music render to a playable file', { skip: !hasFfmpeg }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snipply-render-test-'));
  try {
    const input = path.join(dir, 'input.mp4');
    const music = path.join(dir, 'silence.wav');
    const output = path.join(dir, 'output.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=320x480:d=3:r=24', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', input]);
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-t', '3', music]);
    assert.equal(await renderExtras(input, output, { lookPreset: 'mono', signatureText: 'Snipply', outroText: 'End' }, 3, dir, music), true);
    const streams = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', output], { encoding: 'utf8' });
    assert.match(streams, /video/);
    assert.match(streams, /audio/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
