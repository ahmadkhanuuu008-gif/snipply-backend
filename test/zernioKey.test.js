const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseStoredZernioKeys,
  resolveZernioKey,
  withZernioKeyFallback,
} = require('../src/services/zernioKey');

test('new/plain single key is used for every purpose', () => {
  assert.deepEqual(parseStoredZernioKeys('zk_one_key'), ['zk_one_key']);
  assert.equal(resolveZernioKey('zk_one_key'), 'zk_one_key');
});

test('legacy pair prefers posting and keeps analytics as fallback', () => {
  const stored = JSON.stringify({ posting: 'zk_posting', analytics: 'zk_analytics' });
  assert.deepEqual(parseStoredZernioKeys(stored), ['zk_posting', 'zk_analytics']);
  assert.equal(resolveZernioKey(stored), 'zk_posting');
});

test('legacy analytics-only key works for posting and vice versa', () => {
  assert.deepEqual(parseStoredZernioKeys(JSON.stringify({ analytics: 'zk_a' })), ['zk_a']);
  assert.deepEqual(parseStoredZernioKeys(JSON.stringify({ posting: 'zk_p' })), ['zk_p']);
});

test('duplicate legacy keys collapse to one candidate', () => {
  const stored = JSON.stringify({ posting: 'zk_same', analytics: 'zk_same' });
  assert.deepEqual(parseStoredZernioKeys(stored), ['zk_same']);
});

test('empty or unusable stored values mean not connected', () => {
  assert.deepEqual(parseStoredZernioKeys(''), []);
  assert.deepEqual(parseStoredZernioKeys(null), []);
  assert.deepEqual(parseStoredZernioKeys(JSON.stringify({ posting: '', analytics: null })), []);
});

test('fallback tries the second legacy key only on Zernio auth rejection', async () => {
  const tried = [];
  const { apiKey, result } = await withZernioKeyFallback(['zk_posting', 'zk_analytics'], async (key) => {
    tried.push(key);
    if (key === 'zk_posting') {
      const err = new Error('unauthorized');
      err.status = 401;
      throw err;
    }
    return 'accounts';
  });
  assert.deepEqual(tried, ['zk_posting', 'zk_analytics']);
  assert.equal(apiKey, 'zk_analytics');
  assert.equal(result, 'accounts');
});

test('non-auth failures are not retried with another key', async () => {
  const tried = [];
  await assert.rejects(
    withZernioKeyFallback(['zk_posting', 'zk_analytics'], async (key) => {
      tried.push(key);
      const err = new Error('rate limited');
      err.status = 429;
      throw err;
    }),
    /rate limited/,
  );
  assert.deepEqual(tried, ['zk_posting']);
});
