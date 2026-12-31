// Run: node test/hardening.test.js  (no network, no DB)
const assert = require('assert');
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test';
const turnstile = require('../src/middleware/turnstile');

(async () => {
  // Turnstile: secret set + no token => 403 (enforced once keys configured)
  process.env.TURNSTILE_SECRET_KEY = 'test-secret';
  let status = null;
  await turnstile({ headers: {}, body: {} }, { status: (s) => ({ json: () => { status = s; } }) },
    () => { throw new Error('should not pass'); });
  assert.strictEqual(status, 403, 'missing token rejected');

  // Admin fail-closed logic mirrored: unset secret never matches missing header
  const crypto = require('crypto');
  const ok = (adminKey, secret) => !!secret && typeof adminKey === 'string' &&
    adminKey.length === secret.length &&
    crypto.timingSafeEqual(Buffer.from(adminKey), Buffer.from(secret));
  assert.strictEqual(ok(undefined, undefined), false);
  assert.strictEqual(ok('x', undefined), false);
  assert.strictEqual(ok('right', 'right'), true);
  assert.strictEqual(ok('wrong', 'right'), false);

  // Credits gate source: no draft bypass, no fail-open paths
  const src = require('fs').readFileSync(__dirname + '/../src/middleware/usageLimit.js', 'utf8');
  assert.ok(!/body\.draft/.test(src), 'draft bypass removed');
  assert.ok(!/if \(error \|\| !user\) return next/.test(src), 'no fail-open on DB error');
  assert.ok((src.match(/credits_check_failed/g) || []).length >= 3, 'fail-closed 503s present');

  // Turnstile wired on clip-starting routes
  const videos = require('fs').readFileSync(__dirname + '/../src/routes/videos.js', 'utf8');
  const auto = require('fs').readFileSync(__dirname + '/../src/routes/autoEdit.js', 'utf8');
  assert.ok(/upload-url', auth, turnstile/.test(videos));
  assert.ok(/youtube', auth, turnstile, usageLimit/.test(videos));
  assert.ok(/process', auth, turnstile, usageLimit/.test(videos));
  assert.ok(/process', auth, turnstile, usageLimit\(3\)/.test(auto));
  console.log('hardening tests: all passed');
})().catch((e) => { console.error(e); process.exit(1); });
