// Xkiro per-job models, expiry, key lanes (no network, no key values).
const assert = require('assert');
const { jobModels, xkiroKeys, xkiroLane, xkiroSummary } = require('../src/services/xkiro');
const before = new Date('2026-12-31T12:00:00Z'), after = new Date('2027-01-10T00:00:00Z');
assert.deepStrictEqual(jobModels('clipping', before).primary,
  ['openai/gpt-6.1-terra:free', 'qwen/qwen3.8-max:free']);
assert.deepStrictEqual(jobModels('clipping', after).primary, ['qwen/qwen3.8-max:free']); // promo expired, skipped
assert.deepStrictEqual(jobModels('hook', after).primary, ['qwen/qwen3.7-flash:free']); // fallback promoted
assert.deepStrictEqual(jobModels('translate', after).primary, ['qwen/qwen3.5-plus:free']);
assert.strictEqual(jobModels('hinglish', before).primary[0], 'qwen/qwen3.7-plus:free');
assert.strictEqual(jobModels('motion', before).primary[0], 'qwen/qwen3.8-max-preview:free');
const env = { XKIRO_API_KEY: 'k1', XKIRO_API_KEY_2: 'k2' };
assert.deepStrictEqual(xkiroKeys(env), ['k1', 'k2']);
assert.notStrictEqual(xkiroLane('hook', env).key, xkiroLane('caption', env).key); // parallel agents, different lanes
assert.strictEqual(xkiroLane('clipping', env).lanes, 2);
const sum = xkiroSummary(env);
assert.strictEqual(sum.keys, 2); assert.ok(!JSON.stringify(sum).includes('k1'));
console.log('xkiroModels tests passed');
