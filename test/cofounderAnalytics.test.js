const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { roleFor, canDeleteSignedLetter, maskEmail } = require('../src/services/cofounderAccess');

const env = { ANALYTICS_VIEWER_EMAILS: 'Friend@Example.com, other@example.com' };

test('owner emails are owners', () => {
  assert.equal(roleFor('snipplytools@gmail.com', env), 'owner');
  assert.equal(roleFor('quantumbytexyz@gmail.com', env), 'owner');
});

test('friend email from env is viewer only', () => {
  assert.equal(roleFor('friend@example.com', env), 'viewer');
});

test('everyone else gets nothing', () => {
  assert.equal(roleFor('random@example.com', env), null);
  assert.equal(roleFor('', env), null);
  assert.equal(roleFor('friend@example.com', {}), null);
});

test('viewer sees masked emails', () => {
  assert.equal(maskEmail('ahmadkhan@gmail.com'), 'ah***@gmail.com');
  assert.equal(maskEmail(''), 'user');
});

test('only Ahmad owner can delete a signed letter; Faizan viewer cannot', () => {
  const faizanEnv = { ANALYTICS_VIEWER_EMAILS: 'faizanmohmand572@gmail.com' };
  assert.equal(canDeleteSignedLetter('snipplytools@gmail.com', faizanEnv), true);
  assert.equal(canDeleteSignedLetter('quantumbytexyz@gmail.com', faizanEnv), true);
  assert.equal(canDeleteSignedLetter('faizanmohmand572@gmail.com', faizanEnv), false);
  assert.equal(canDeleteSignedLetter('random@example.com', faizanEnv), false);
  assert.equal(canDeleteSignedLetter('', faizanEnv), false);
});

test('analytics writes: sign own letter + owner-only signed-letter delete', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/routes/adminAnalytics.js'), 'utf8');
  assert.match(src, /router\.get\('\/policies', auth,/);
  assert.match(src, /router\.post\('\/policies\/sign'/);
  // Exactly one DELETE route, guarded by the owner-only check before any DB delete.
  assert.equal((src.match(/router\.delete\(/g) || []).length, 1);
  assert.match(src, /router\.delete\('\/policies\/signed\/:id', auth,/);
  assert.match(src, /if \(!canDeleteSignedLetter\(req\.user\?\.email\)\)/);
  assert.match(src, /Only Ahmad can delete signed letters\./);
  assert.ok(src.indexOf('canDeleteSignedLetter(req.user') < src.indexOf(".delete().eq('id', id)"));
  assert.doesNotMatch(src, /router\.(put|patch)\(/);
  assert.equal((src.match(/\.insert\(/g) || []).length, 1);
  assert.match(src, /cofounder_signed_letters/);
});
