const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { listCaptionStyles, resolveCaptionStyle } = require('../src/services/captionStyles');
const { BANGER_NAMES } = require('../src/services/captionBanger');
const { buildAssFile } = require('../src/services/captions');
const { CAPTION_STYLES, validateSettings } = require('../src/services/settingsSchema');

test('exactly the 13 kept styles (8 banger + 5 hover), in order', () => {
  assert.strictEqual(BANGER_NAMES.length, 13);
  assert.deepStrictEqual(listCaptionStyles().map((s) => s.name), BANGER_NAMES);
  assert.deepStrictEqual(CAPTION_STYLES, BANGER_NAMES);
  assert.strictEqual(BANGER_NAMES[0], 'Risk Taker');
  assert.deepStrictEqual(BANGER_NAMES.slice(8), ['Word Cut','Marker Sweep','Negative keywords','Karaoke','Mozi']);
});
test('old style ids fall back to first banger style', () => {
  assert.strictEqual(resolveCaptionStyle('Hustle').name, 'Risk Taker');
  assert.strictEqual(resolveCaptionStyle('clean').name, 'Risk Taker');
  assert.strictEqual(resolveCaptionStyle('Real Shamani').name, 'Real Shamani');
  const { settings, ok } = validateSettings({ captionStyle: 'Neon' });
  assert.strictEqual(ok, true);
  assert.strictEqual(settings.captionStyle, 'Risk Taker');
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
