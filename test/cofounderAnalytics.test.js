const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { roleFor, maskEmail } = require('../src/services/cofounderAccess');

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

test('analytics read-only; only write is signing own letter in Policies', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/routes/adminAnalytics.js'), 'utf8');
  assert.match(src, /router\.get\('\/policies', auth,/);
  assert.match(src, /router\.post\('\/policies\/sign'/);
  assert.doesNotMatch(src, /router\.(put|patch|delete)\(/);
  assert.equal((src.match(/\.insert\(/g) || []).length, 1);
  assert.match(src, /cofounder_signed_letters/);
});
