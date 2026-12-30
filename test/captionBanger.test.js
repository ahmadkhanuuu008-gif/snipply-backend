const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { listCaptionStyles, resolveCaptionStyle } = require('../src/services/captionStyles');
const { BANGER_NAMES } = require('../src/services/captionBanger');
const { buildAssFile } = require('../src/services/captions');
const { CAPTION_STYLES, validateSettings } = require('../src/services/settingsSchema');

test('exactly the 48 banger styles, in order', () => {
  assert.strictEqual(BANGER_NAMES.length, 48);
  assert.deepStrictEqual(listCaptionStyles().map((s) => s.name), BANGER_NAMES);
  assert.deepStrictEqual(CAPTION_STYLES, BANGER_NAMES);
  assert.strictEqual(BANGER_NAMES[0], 'Blueberry');
  assert.strictEqual(BANGER_NAMES[47], 'Pure Art');
});
test('old style ids fall back to first banger style', () => {
  assert.strictEqual(resolveCaptionStyle('Hustle').name, 'Blueberry');
  assert.strictEqual(resolveCaptionStyle('clean').name, 'Blueberry');
  assert.strictEqual(resolveCaptionStyle('Real Shamani').name, 'Real Shamani');
  const { settings, ok } = validateSettings({ captionStyle: 'Neon' });
  assert.strictEqual(ok, true);
  assert.strictEqual(settings.captionStyle, 'Blueberry');
});
test('every banger style renders ASS dialogue lines', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snipply-banger-'));
  const words = 'save this for your next edit today we grow fast together now'.split(' ')
    .map((w, i) => ({ word: w, start: i * 0.36, end: (i + 1) * 0.36 }));
  for (const name of BANGER_NAMES) {
    const out = path.join(dir, 'c.ass');
    assert.ok(buildAssFile(out, { words }, 0, 5, { captionStyle: name, captionSize: 20, aspectRatio: '9:16' }), name);
    const ass = fs.readFileSync(out, 'utf8');
    assert.ok((ass.match(/Dialogue:/g) || []).length >= 4, name);
    assert.ok(ass.includes('\\pos('), name);
  }
});
