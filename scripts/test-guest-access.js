/**
 * Local test suite for guest access + usage limits.
 *
 *   node scripts/test-guest-access.js
 *
 * Tests everything that can run without a deployed host. Skips (SKIP) the
 * parts that need the Supabase dashboard steps first:
 *   1. Authentication → Sign In → Anonymous: ON
 *   2. Run migrations/2026-12-24-guest-usage.sql
 *   3. Run migrations/2026-12-24-rls-hardening.sql
 *
 * Requires the backend .env (Supabase + Turnstile test keys).
 */
process.env.REDIS_ENABLED = 'false'; // never start queue/worker side effects

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const BASE = `http://localhost:${process.env.PORT || 3001}`;
const { createClient } = require('@supabase/supabase-js');

const SUPABASE_URL = process.env.SUPABASE_URL;
const ANON_KEY = process.env.SUPABASE_ANON_KEY;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

const EMAIL_A = 'snipply-local-test-a@example.com';
const EMAIL_B = 'snipply-local-test-b@example.com';
const PASSWORD = 'SnipplyLocalTest!2026';

const results = [];
function report(status, name, detail) {
  results.push({ status, name, detail: detail || '' });
  const tag = status === 'PASS' ? '[PASS]' : status === 'FAIL' ? '[FAIL]' : '[SKIP]';
  console.log(`${tag} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function http(method, p, { token, body, headers } = {}) {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(headers || {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  let json = null;
  try { json = await res.json(); } catch {}
  return { status: res.status, json };
}

function monthPeriod(d = new Date()) {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

async function waitForServer(timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(`${BASE}/health`);
      if (r.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function ensureUser(admin, email) {
  const { error: createErr } = await admin.auth.admin.createUser({
    email, password: PASSWORD, email_confirm: true,
  });
  if (createErr && !/already/i.test(createErr.message)) {
    throw new Error(`createUser(${email}): ${createErr.message}`);
  }
  const client = createClient(SUPABASE_URL, ANON_KEY);
  const { data, error } = await client.auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw new Error(`signInWithPassword(${email}): ${error.message}`);
  return { client, token: data.session.access_token, userId: data.user.id };
}

async function main() {
  console.log('== boot ==');
  require('../src/index.js');
  const up = await waitForServer();
  if (!up) { console.log('server did not start'); process.exit(1); }
  report('PASS', 'backend boots and /health answers');

  const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

  // ── Phase 1: no DB needed ────────────────────────────────────────────────
  let r = await http('GET', '/');
  report(r.status === 200 && r.json?.status === 'ok' ? 'PASS' : 'FAIL', 'GET / health');

  r = await http('GET', '/api/config');
  report(r.status === 200 && typeof r.json?.turnstile_site_key === 'string' ? 'PASS' : 'FAIL',
    'GET /api/config exposes turnstile site key', JSON.stringify(r.json));

  r = await http('GET', '/api/stats');
  report(r.status === 401 ? 'PASS' : 'FAIL', 'GET /api/stats without auth → 401', `got ${r.status}`);

  // Turnstile middleware in isolation
  const turnstile = require('../src/middleware/turnstile');
  const SECRET_FROM_ENV = process.env.TURNSTILE_SECRET_KEY;
  const mkRes = () => {
    const res = { code: null, body: null };
    res.status = (c) => { res.code = c; return res; };
    res.json = (b) => { res.body = b; return res; };
    return res;
  };
  {
    const saved = process.env.TURNSTILE_SECRET_KEY;
    delete process.env.TURNSTILE_SECRET_KEY;
    let nexted = false;
    await turnstile({ headers: {}, body: {} }, mkRes(), () => { nexted = true; });
    process.env.TURNSTILE_SECRET_KEY = saved;
    report(nexted ? 'PASS' : 'FAIL', 'turnstile skipped when secret unset (dev mode)');
  }
  {
    process.env.TURNSTILE_SECRET_KEY = '1x0000000000000000000000000000000AA'; // always passes
    const res = mkRes();
    let nexted = false;
    await turnstile({ headers: { 'x-turnstile-token': 'local-test-token' }, body: {}, ip: '127.0.0.1' }, res, () => { nexted = true; });
    report(nexted && !res.code ? 'PASS' : 'FAIL', 'turnstile accepts token (Cloudflare always-pass test secret)',
      nexted ? '' : `status ${res.code}: ${JSON.stringify(res.body)}`);
  }
  {
    process.env.TURNSTILE_SECRET_KEY = '2x0000000000000000000000000000000AA'; // always fails
    const res = mkRes();
    let nexted = false;
    await turnstile({ headers: { 'x-turnstile-token': 'local-test-token' }, body: {}, ip: '127.0.0.1' }, res, () => { nexted = true; });
    report(!nexted && res.code === 403 ? 'PASS' : 'FAIL', 'turnstile rejects invalid token (always-fail test secret)',
      `status ${res.code}`);
    // restore the .env secret so route-level turnstile tests behave normally
    if (SECRET_FROM_ENV !== undefined) process.env.TURNSTILE_SECRET_KEY = SECRET_FROM_ENV;
    else delete process.env.TURNSTILE_SECRET_KEY;
  }

  const usageSvc = require('../src/services/usage');
  {
    const g = usageSvc.limitsFor(true), u = usageSvc.limitsFor(false);
    const ok = g.userLimit === 30 && u.userLimit === 10 && g.ipLimit === 5 && g.dailyLimit === 20;
    report(ok ? 'PASS' : 'FAIL', 'env-driven limits (guest 30 / user 10 / ip 5 / daily 20)',
      JSON.stringify({ g, u }));
    const h1 = usageSvc.hashIp('1.2.3.4'), h2 = usageSvc.hashIp('1.2.3.4');
    report(h1 === h2 && /^[0-9a-f]{64}$/.test(h1) && usageSvc.hashIp('1.2.3.5') !== h1
      ? 'PASS' : 'FAIL', 'hashIp is deterministic peppered sha256');
    report(usageSvc.isGuestUser({ is_anonymous: true }) === true &&
      usageSvc.isGuestUser({ is_anonymous: false }) === false &&
      usageSvc.isGuestUser(null) === false ? 'PASS' : 'FAIL', 'isGuestUser detection');
  }

  // ── Phase 2: authenticated route shapes ──────────────────────────────────
  console.log('== auth + route shapes ==');
  let userA;
  try {
    userA = await ensureUser(admin, EMAIL_A);
    report('PASS', 'test user A created/signed in');
  } catch (err) {
    report('FAIL', 'test user A created/signed in', err.message);
    return finish();
  }

  r = await http('GET', '/api/videos/usage', { token: userA.token });
  const usageOk = r.status === 200 && typeof r.json?.used === 'number' &&
    typeof r.json?.limit === 'number' && typeof r.json?.resets_on === 'string';
  report(usageOk ? 'PASS' : 'FAIL', 'GET /api/videos/usage shape', JSON.stringify(r.json));

  r = await http('POST', '/api/videos/upload-url', { token: userA.token, body: { filename: 'x.mp4', contentType: 'video/mp4', fileSize: 1000 } });
  report(r.status === 403 ? 'PASS' : 'FAIL', 'upload-url without Turnstile token → 403', `got ${r.status}: ${JSON.stringify(r.json)}`);

  // ── Phase 3: migration-dependent ─────────────────────────────────────────
  console.log('== usage table / RPCs ==');
  const { error: tableErr } = await admin.from('usage').select('scope').limit(1);
  const hasUsageTable = !tableErr;
  if (!hasUsageTable) {
    report('SKIP', 'usage table missing — run migrations/2026-12-24-guest-usage.sql first',
      tableErr.message);
  } else {
    r = await http('GET', '/api/stats', { token: userA.token });
    const s = r.json || {};
    const statsOk = r.status === 200 &&
      ['clips_used', 'clips_limit', 'clips_remaining', 'resets_on', 'is_guest'].every((k) => k in s) &&
      typeof s.clips_used === 'number' && typeof s.clips_limit === 'number' &&
      typeof s.clips_remaining === 'number' && typeof s.resets_on === 'string' &&
      typeof s.is_guest === 'boolean';
    report(statsOk ? 'PASS' : 'FAIL', 'GET /api/stats contract (req 6)', JSON.stringify(s));
    report(s.clips_limit === 10 && s.is_guest === false ? 'PASS' : 'FAIL',
      'signed-in stats: limit 10, is_guest false', JSON.stringify(s));

    // Parallel claim: 6 concurrent against a limit of 3 → exactly 3 succeed
    const period = monthPeriod();
    await admin.from('usage').delete().eq('scope', 'user').eq('key', userA.userId).eq('period', period);
    const claims = await Promise.all(Array.from({ length: 6 }, () =>
      admin.rpc('claim_clip_slot', {
        p_user_id: userA.userId, p_is_guest: false, p_ip_hash: null,
        p_user_limit: 3, p_ip_limit: 0, p_daily_limit: 0,
      })));
    const oks = claims.filter((c) => !c.error && c.data?.ok === true).length;
    const errs = claims.filter((c) => c.error).map((c) => c.error.message);
    report(oks === 3 && errs.length === 0 ? 'PASS' : 'FAIL',
      'parallel claims: 6 concurrent, limit 3 → exactly 3 allowed', `oks=${oks} errs=${errs.join('; ') || 'none'}`);

    const after = await usageSvc.getUsage({ userId: userA.userId, isGuest: false });
    report(after.clips_used === 3 && after.clips_remaining === after.clips_limit - 3 ? 'PASS' : 'FAIL',
      'getUsage reflects claims', JSON.stringify(after));

    // Refund 3 → back to 0
    for (let i = 0; i < 3; i++) {
      await usageSvc.refundSlot({ userId: userA.userId, isGuest: false, ipHash: null });
    }
    const refunded = await usageSvc.getUsage({ userId: userA.userId, isGuest: false });
    report(refunded.clips_used === 0 ? 'PASS' : 'FAIL', 'refunds return slots to 0', JSON.stringify(refunded));

    // Guest daily + IP caps via RPC (fake user ids so user cap never trips)
    const fakeId = '11111111-1111-4111-8111-111111111111';
    await admin.from('usage').delete().eq('scope', 'daily').eq('key', 'guest');
    await admin.from('usage').delete().eq('scope', 'ip').eq('key', 'local-test-ip');
    let dailyAllowed = 0;
    for (let i = 0; i < 5; i++) {
      const c = await admin.rpc('claim_clip_slot', {
        p_user_id: fakeId, p_is_guest: true, p_ip_hash: 'local-test-ip',
        p_user_limit: 999, p_ip_limit: 999, p_daily_limit: 3,
      });
      if (!c.error && c.data?.ok) dailyAllowed++;
      else if (!c.error && c.data?.reason === 'daily_limit') break;
    }
    report(dailyAllowed === 3 ? 'PASS' : 'FAIL', 'daily guest cap = 3 then rejected', `allowed=${dailyAllowed}`);
    await admin.from('usage').delete().eq('scope', 'daily').eq('key', 'guest');
    await admin.from('usage').delete().eq('scope', 'ip').eq('key', 'local-test-ip');

    let ipAllowed = 0;
    let ipReason = '';
    for (let i = 0; i < 5; i++) {
      const c = await admin.rpc('claim_clip_slot', {
        p_user_id: fakeId, p_is_guest: true, p_ip_hash: 'local-test-ip',
        p_user_limit: 999, p_ip_limit: 2, p_daily_limit: 0,
      });
      if (!c.error && c.data?.ok) ipAllowed++;
      else if (!c.error && c.data?.reason) { ipReason = c.data.reason; break; }
    }
    report(ipAllowed === 2 && ipReason === 'ip_limit' ? 'PASS' : 'FAIL',
      'per-IP guest cap = 2 then rejected', `allowed=${ipAllowed} reason=${ipReason}`);
    await admin.from('usage').delete().eq('scope', 'ip').eq('key', 'local-test-ip');
    await admin.from('usage').delete().eq('scope', 'user').eq('key', fakeId);

    // Route 429: user already at limit → /process rejects BEFORE queueing.
    // Turnstile already got its own tests above (missing token → 403); disable
    // it here so we can exercise the claim logic without a browser widget.
    const savedSecret = process.env.TURNSTILE_SECRET_KEY;
    delete process.env.TURNSTILE_SECRET_KEY;
    const draft = await admin.from('videos').insert({
      user_id: userA.userId, file_key: 'uploads/local-test/draft.mp4',
      original_name: 'local-test', status: 'draft',
    }).select().single();
    if (draft.error) {
      report('FAIL', 'create draft video for 429 test', draft.error.message);
    } else {
      await admin.from('usage').upsert(
        { scope: 'user', key: userA.userId, period, clips_used: 10 },
        { onConflict: 'scope,key,period' });
      r = await http('POST', `/api/videos/${draft.data.id}/process`, { token: userA.token, body: {} });
      report(r.status === 429 ? 'PASS' : 'FAIL', 'over-limit /process → 429', `got ${r.status}: ${JSON.stringify(r.json)}`);
      const mid = await usageSvc.getUsage({ userId: userA.userId, isGuest: false });
      report(mid.clips_used === 10 ? 'PASS' : 'FAIL', 'rejected claim left counter untouched (no charge)', `used=${mid.clips_used}`);

      // Route 409: video already queued → 409, no charge
      await admin.from('videos').update({ status: 'queued' }).eq('id', draft.data.id);
      r = await http('POST', `/api/videos/${draft.data.id}/process`, { token: userA.token, body: {} });
      report(r.status === 409 ? 'PASS' : 'FAIL', 'already-queued /process → 409', `got ${r.status}`);
      const post409 = await usageSvc.getUsage({ userId: userA.userId, isGuest: false });
      report(post409.clips_used === 10 ? 'PASS' : 'FAIL', '409 path did not charge', `used=${post409.clips_used}`);

      await admin.from('videos').delete().eq('id', draft.data.id);
      await admin.from('usage').delete().eq('scope', 'user').eq('key', userA.userId).eq('period', period);
    }
    process.env.TURNSTILE_SECRET_KEY = savedSecret;

    // Worker failure refunds the slot (data.claim rides in job data)
    await admin.rpc('claim_clip_slot', {
      p_user_id: userA.userId, p_is_guest: false, p_ip_hash: null,
      p_user_limit: 10, p_ip_limit: 0, p_daily_limit: 0,
    });
    const beforeWorker = await usageSvc.getUsage({ userId: userA.userId, isGuest: false });
    const { processVideoJob } = require('../src/workers/videoWorker');
    let threw = false;
    try {
      await Promise.race([
        processVideoJob({
          videoId: '00000000-0000-0000-0000-000000000000',
          userId: userA.userId,
          fileKey: 'uploads/nonexistent/local-test.mp4',
          claim: { userId: userA.userId, isGuest: false, ipHash: null },
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 45000)),
      ]);
    } catch { threw = true; }
    const afterWorker = await usageSvc.getUsage({ userId: userA.userId, isGuest: false });
    if (threw && afterWorker.clips_used === beforeWorker.clips_used - 1) {
      report('PASS', 'worker failure refunds the charged slot', `used ${beforeWorker.clips_used} → ${afterWorker.clips_used}`);
    } else if (!threw) {
      report('SKIP', 'worker failure refunds the charged slot', 'job did not fail within 45s');
    } else {
      report('FAIL', 'worker failure refunds the charged slot',
        `used ${beforeWorker.clips_used} → ${afterWorker.clips_used}`);
    }
    await admin.from('usage').delete().eq('scope', 'user').eq('key', userA.userId).eq('period', period);
  }

  // ── Phase 4: guest anonymous sign-in (dashboard setting) ─────────────────
  console.log('== guest flow ==');
  const anon = createClient(SUPABASE_URL, ANON_KEY);
  const { data: anonData, error: anonErr } = await anon.auth.signInAnonymously();
  if (anonErr) {
    report('FAIL', 'signInAnonymously (enable Authentication → Sign In → Anonymous)',
      anonErr.message);
  } else {
    report('PASS', 'signInAnonymously works', `user ${anonData.user.id.slice(0, 8)}…`);
    if (hasUsageTable) {
      r = await http('GET', '/api/stats', { token: anonData.session.access_token });
      const g = r.json || {};
      report(r.status === 200 && g.is_guest === true && g.clips_limit === 30
        ? 'PASS' : 'FAIL', 'guest stats: is_guest true, limit 30', JSON.stringify(g));
      await admin.from('usage').delete().eq('scope', 'user').eq('key', anonData.user.id);
    } else {
      report('SKIP', 'guest stats (usage table missing)');
    }
    try { await admin.auth.admin.deleteUser(anonData.user.id); } catch {}
  }

  // ── Phase 5: RLS hardening ───────────────────────────────────────────────
  console.log('== RLS ==');
  let userB = null;
  try { userB = await ensureUser(admin, EMAIL_B); } catch (err) {
    report('FAIL', 'test user B created', err.message);
  }
  const bVideo = userB ? await admin.from('videos').insert({
    user_id: userB.userId,
    file_key: 'uploads/local-test/secret-b.mp4',
    original_name: 'B secret video', status: 'draft',
  }).select().single() : null;

  if (!bVideo?.data) {
    report('SKIP', "user A cannot see user B's videos", 'user B / B video unavailable');
  } else {
    const { data: rows, error } = await userA.client.from('videos').select('id, user_id');
    if (error) report('FAIL', 'user A can read videos table', error.message);
    else {
      const leaked = (rows || []).some((v) => v.id === bVideo.data.id);
      report(leaked ? 'FAIL' : 'PASS', "user A cannot see user B's videos",
        leaked ? "B's row visible!" : `${(rows || []).length} row(s), none of B's`);
    }
  }
  {
    const { data: rows, error } = await userA.client.from('users').select('id, email');
    if (error) report('FAIL', 'user A can read own users row', error.message);
    else report((rows || []).length === 1 && rows[0].id === userA.userId ? 'PASS' : 'FAIL',
      'user A sees only their own users row', JSON.stringify(rows));
  }
  {
    // RLS with no UPDATE policy returns 0 affected rows (not necessarily an error)
    const { data: updatedRows, error } = await userA.client.from('users')
      .update({ clips_this_month: 999 }).eq('id', userA.userId).select('id, clips_this_month');
    if (error || !updatedRows || updatedRows.length === 0) {
      report('PASS', 'user cannot edit own usage counter (update rejected)',
        error ? error.message : 'RLS blocked UPDATE — 0 rows returned');
    } else {
      report('FAIL', 'user cannot edit own usage counter (update SUCCEEDED — run rls-hardening.sql)');
      await admin.from('users').update({ clips_this_month: 0 }).eq('id', userA.userId);
    }
  }
  {
    const { data, error } = await userA.client.from('usage').select('*').limit(1);
    report(error ? 'PASS' : (data && data.length === 0 ? 'PASS' : 'FAIL'),
      'client cannot read usage table', error ? error.message : `${data?.length} rows visible`);
  }
  {
    const { error } = await userA.client.rpc('claim_clip_slot', {
      p_user_id: userA.userId, p_is_guest: false, p_ip_hash: null,
      p_user_limit: 9999, p_ip_limit: 0, p_daily_limit: 0,
    });
    report(error ? 'PASS' : 'FAIL', 'client cannot call claim_clip_slot RPC',
      error ? error.message : 'RPC succeeded for client!');
    if (!error) await admin.from('usage').delete().eq('scope', 'user').eq('key', userA.userId);
  }

  // cleanup: remove test videos, usage rows and test users
  await admin.from('videos').delete().eq('user_id', userA.userId); // includes upload-url drafts
  if (bVideo?.data) await admin.from('videos').delete().eq('id', bVideo.data.id);
  await admin.from('usage').delete().eq('scope', 'user').eq('key', userA.userId);
  for (const email of [EMAIL_A, EMAIL_B]) {
    try {
      const { data: list } = await admin.auth.admin.listUsers({ perPage: 1000 });
      const u = (list?.users || []).find((x) => x.email === email);
      if (u) await admin.auth.admin.deleteUser(u.id);
    } catch {}
  }

  finish();
}

function finish() {
  const pass = results.filter((x) => x.status === 'PASS').length;
  const fail = results.filter((x) => x.status === 'FAIL').length;
  const skip = results.filter((x) => x.status === 'SKIP').length;
  console.log(`\n== summary: ${pass} passed, ${fail} failed, ${skip} skipped ==`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('suite crashed:', err);
  process.exit(1);
});
