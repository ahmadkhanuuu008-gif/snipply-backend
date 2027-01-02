// QA 2027-01-02: motion-OFF glitch, reframe crop offsets, thumbnail validation.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { sourceRegion, buildLayoutFilter, RATIOS } = require('../src/services/reframeLayout');

test('reframe pre-crop offsets can be 0 and stay inside the frame', () => {
  for (const crop of ['4:3', '1:1']) {
    const r = sourceRegion(640, 360, crop, null);
    assert.ok(r.x >= 0 && r.y >= 0, `${crop} offset ${r.x},${r.y}`);
    assert.ok(r.x + r.w <= 640 && r.y + r.h <= 360, `${crop} region ${JSON.stringify(r)} exceeds frame`);
  }
  assert.deepEqual(sourceRegion(640, 360, '4:3', null), { x: 80, y: 0, w: 480, h: 360 });
  assert.deepEqual(sourceRegion(640, 360, '1:1', null), { x: 140, y: 0, w: 360, h: 360 });
});

test('reframe layout filters target exact ratio sizes', async () => {
  for (const [ratio, layout, crop] of [['9:16','fill','original'],['16:9','fit','4:3'],['1:1','split','1:1'],['4:5','four','original'],['9:16','screenshare','4:3']]) {
    const f = await buildLayoutFilter({ ratio, layout, crop, iw: 640, ih: 360, fps: 30, track: null });
    const [W, H] = RATIOS[ratio];
    assert.ok(f.includes(`${W}`) || f.includes(`${W/2}`), `${ratio}/${layout} filter missing width for ${W}x${H}: ${f}`);
    assert.ok(!/crop=\d+:\d+:\d+:2[,)]/.test(f) || crop === 'original', `${ratio}/${layout}/${crop} has forced 2px y-offset: ${f}`);
  }
});

test('auto edit motion OFF adds no glitch/grid/flash fallback', () => {
  const s = fs.readFileSync('src/services/autoEdit.js', 'utf8');
  assert.match(s, /motionGraphics\s*\n?\s*\? `drawgrid/);
  assert.match(s, /: 'null'\)/);
});

test('thumbnail generate validation is exact-choice, before Cloudflare check', () => {
  process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test';
  const { validateGenerateInput } = require('../src/routes/thumbnails');
  assert.equal(validateGenerateInput({ prompt: '' }).error, 'Describe your thumbnail first.');
  assert.match(validateGenerateInput({ prompt: 'x', ratio: '4:3' }).error, /Choose a ratio/);
  assert.match(validateGenerateInput({ prompt: 'x', style: 'bogus' }).error, /Choose a style/);
  assert.match(validateGenerateInput({ prompt: 'x', faceImage: 'data:image/jpeg;base64,AAAA' }).error, /face photo/);
  const ok = validateGenerateInput({ prompt: 'rocket', title: 'GO', ratio: '9:16', style: 'vs' });
  assert.equal(ok.vertical, true); assert.equal(ok.style, 'vs'); assert.equal(ok.faceBuf, null);
  const dflt = validateGenerateInput({ prompt: 'rocket' });
  assert.equal(dflt.vertical, false); assert.equal(dflt.style, 'viral');
});
