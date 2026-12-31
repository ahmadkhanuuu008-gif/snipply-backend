// Agent pool: per-agent key lanes, parallel firing, counts-only summary.
const assert = require('assert');
const { resolveAgentLanes, agentPoolSummary, llmJson } = require('../src/services/autoEditAgents');

const env = { GROQ_API_KEY: 'shared-groq', GEMINI_API_KEY: 'shared-gemini',
  AUTOEDIT_HOOK_API_KEYS: 'groq:hook1,gemini:hook2',
  AUTOEDIT_MOTION_PROVIDER: 'openrouter', AUTOEDIT_MOTION_API_KEYS: 'm1,m2' };

// Own keys assigned per agent, providers parsed from prefixes.
assert.deepStrictEqual(resolveAgentLanes('hook', env).lanes,
  [{ provider: 'groq', key: 'hook1' }, { provider: 'gemini', key: 'hook2' }]);
assert.deepStrictEqual(resolveAgentLanes('motion', env).lanes.map((l) => l.provider), ['openrouter', 'openrouter']);
// No own keys -> shared fallback.
assert.strictEqual(resolveAgentLanes('caption', env).source, 'shared keys');
assert.strictEqual(resolveAgentLanes('caption', env).lanes.length, 2);
// Summary: counts/providers only, no key values anywhere.
const sum = agentPoolSummary(env);
assert.strictEqual(sum.hook.keys, 2); assert.strictEqual(sum.qc.keys, 2);
assert.ok(!JSON.stringify(sum).includes('hook1') && !JSON.stringify(sum).includes('shared-groq'));

(async () => {
  // All of an agent's keys fire in parallel; first good JSON wins.
  const fired = [];
  const call = async (provider, key) => { fired.push(key);
    if (key === 'hook1') { await new Promise((r) => setTimeout(r, 60)); return { slow: true }; }
    return { giantWord: 'Prospects' }; };
  const res = await llmJson('p', { role: 'hook', env, call });
  assert.deepStrictEqual(fired.sort(), ['hook1', 'hook2']); // both fired, not rotation
  assert.strictEqual(res.data.giantWord, 'Prospects'); assert.strictEqual(res.via, 'Gemini');
  // Independent agents in parallel (Promise.all) all complete.
  const t0 = Date.now();
  const slow = async () => { await new Promise((r) => setTimeout(r, 80)); return { ok: 1 }; };
  await Promise.all(['hook', 'caption', 'motion'].map((role) => llmJson('p', { role, env, call: slow })));
  assert.ok(Date.now() - t0 < 200, 'agents ran in parallel, not one by one');
  console.log('agentPool tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
