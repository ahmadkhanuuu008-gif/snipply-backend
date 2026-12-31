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

test('analytics router is read-only: single GET, no writes', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/routes/adminAnalytics.js'), 'utf8');
  assert.match(src, /router\.get\('\/', auth,/);
  assert.doesNotMatch(src, /router\.(post|put|patch|delete)\(/);
  assert.doesNotMatch(src, /\.insert\(|\.update\(|\.delete\(|\.upsert\(/);
});
