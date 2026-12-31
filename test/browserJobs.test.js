const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const {
  createHandlers, createRouter, parsePlanBody, normalizeWorkflow,
  verifyOutputExistsDefault, BROWSER_JOB_CREDIT_COST, MAX_OUTPUT_BYTES,
} = require('../src/routes/browserJobs');
const { validateSettings } = require('../src/services/settingsSchema');

// ── Minimal fake of the supabase query builder shapes browserJobs uses ──
class FakeQuery {
  constructor(db, table) {
    this.db = db; this.table = table; this.op = 'select';
    this.filters = []; this.row = null; this.limitN = null;
  }
  select() { return this; }
  insert(row) { this.op = 'insert'; this.row = row; return this; }
  update(row) { this.op = 'update'; this.row = row; return this; }
  eq(col, val) { this.filters.push((r) => r[col] === val); return this; }
  in(col, vals) { this.filters.push((r) => vals.includes(r[col])); return this; }
  order() { return this; }
  limit(n) { this.limitN = n; return this; }
  matched() { return this.db[this.table].filter((r) => this.filters.every((f) => f(r))); }
  execute() {
    if (this.op === 'insert') {
      if (this.table === 'clips' && this.db.failClipMetadataInsert && 'description' in this.row) {
        return { data: null, error: { message: 'column "description" of relation "clips" does not exist' } };
      }
      if (this.table === 'clips' && this.db.failClipInsert) {
        return { data: null, error: { message: 'insert failed' } };
      }
      const row = { id: `row-${++this.db.seq}`, created_at: new Date(1700000000000 + this.db.seq * 1000).toISOString(), ...structuredClone(this.row) };
      this.db[this.table].push(row);
      return { data: [row], error: null };
    }
    if (this.op === 'update') {
      const rows = this.matched();
      for (const r of rows) Object.assign(r, structuredClone(this.row));
      return { data: rows, error: null };
    }
    let rows = this.matched();
    if (this.limitN != null) rows = rows.slice(0, this.limitN);
    return { data: rows, error: null };
  }
  async single() {
    const { data, error } = this.execute();
    if (error) return { data: null, error };
    return data && data[0] ? { data: data[0], error: null } : { data: null, error: { message: 'no rows' } };
  }
  async maybeSingle() {
    const { data, error } = this.execute();
    return { data: (data && data[0]) || null, error };
  }
  then(resolve, reject) {
    try { resolve(this.execute()); } catch (e) { reject(e); }
  }
}

function makeDeps(overrides = {}) {
  const db = { videos: [], clips: [], seq: 0, failClipMetadataInsert: false, failClipInsert: false };
  const burns = [];
  const outputs = new Map(); // fileKey -> size
  let uuidSeq = 0;
  const deps = {
    supabase: { from: (table) => new FakeQuery(db, table) },
    getPresignedUploadUrl: async (key) => `https://upload.example/${key}`,
    getSignedUrl: async (key) => `https://download.example/${key}`,
    burnCredits: async (userId, cost) => { burns.push([userId, cost]); },
    costForWorkflow: (w) => (w === 'captions' || w === 'auto-edit' ? 3 : 6),
    uuid: () => `uuid-${++uuidSeq}`,
    verifyOutputExists: async (key) => ({ exists: outputs.has(key), size: outputs.get(key) || 0 }),
    validateSettings,
    now: () => new Date('2026-12-31T00:00:00.000Z'),
    ...overrides,
  };
  return { deps, db, burns, outputs, handlers: createHandlers(deps) };
}

const req = (body, userId = 'user-1') => ({ user: { id: userId }, body });
function res() {
  return {
    statusCode: 200, body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

async function planJob(handlers, workflow = 'captions') {
  const r = res();
  await handlers.plan(req({ workflow, filename: 'talk.mp4' }), r);
  assert.equal(r.statusCode, 201, JSON.stringify(r.body));
  return r.body;
}

test('parsePlanBody: workflows, aliases, rejections', () => {
  assert.equal(normalizeWorkflow('autoEdit'), 'auto-edit');
  assert.equal(parsePlanBody({ workflow: 'captions' }).ok, true);
  assert.equal(parsePlanBody({ workflow: 'auto-edit', contentType: 'video/webm' }).value.contentType, 'video/webm');
  assert.equal(parsePlanBody({ workflow: 'clips' }).ok, false);
  assert.equal(parsePlanBody({}).ok, false);
  assert.equal(parsePlanBody({ workflow: 'captions', contentType: 'text/html' }).ok, false);
  const big = parsePlanBody({ workflow: 'captions', fileSize: MAX_OUTPUT_BYTES + 1 });
  assert.equal(big.ok, false);
  assert.equal(big.status, 413);
  assert.equal(BROWSER_JOB_CREDIT_COST, 3);
});

test('plan creates a draft + presigned output URL and does NOT burn credits', async () => {
  const { handlers, db, burns } = makeDeps();
  for (const workflow of ['captions', 'auto-edit']) {
    const body = await planJob(handlers, workflow);
    assert.equal(body.workflow, workflow);
    assert.equal(body.cost, 3);
    assert.equal(body.status, 'draft');
    assert.match(body.uploadUrl, /^https:\/\/upload\.example\/browser-outputs\/user-1\//);
    assert.equal(body.outputFileKey, body.fileKey);
  }
  assert.equal(db.videos.length, 2);
  assert.equal(db.videos[0].status, 'draft');
  assert.equal(db.videos[0].settings.workflow, 'captions');
  assert.equal(db.videos[0].settings.browserJob.engine, 'browser');
  assert.equal(db.videos[0].settings.browserJob.creditsBurned, false);
  assert.equal(db.videos[0].file_key, db.videos[0].settings.browserJob.outputFileKey);
  assert.deepEqual(burns, []);
});

test('plan rejects invalid settings like the server process route', async () => {
  const { handlers, db } = makeDeps();
  const r = res();
  await handlers.plan(req({ workflow: 'captions', settings: { look: 'bogus' } }), r);
  assert.equal(r.statusCode, 400);
  assert.equal(db.videos.length, 0);
});

test('complete verifies output, creates clip, marks completed, burns 3 once', async () => {
  const { handlers, db, burns, outputs } = makeDeps();
  const planned = await planJob(handlers, 'auto-edit');
  outputs.set(planned.outputFileKey, 123456);
  const r = res();
  await handlers.complete(req({ videoId: planned.videoId, duration: 42.5, title: 'My best edit ever' }), r);
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, 'completed');
  assert.equal(r.body.alreadyCompleted, false);
  assert.equal(r.body.creditsBurned, true);
  assert.equal(r.body.cost, 3);
  assert.equal(r.body.outputSize, 123456);
  assert.match(r.body.downloadUrl, /^https:\/\/download\.example\//);
  assert.equal(db.videos[0].status, 'completed');
  assert.equal(db.videos[0].clips_count, 1);
  assert.equal(db.videos[0].settings.browserJob.creditsBurned, true);
  assert.equal(db.clips.length, 1);
  assert.equal(db.clips[0].model, 'browser-auto-edit');
  assert.equal(db.clips[0].file_key, planned.outputFileKey);
  assert.equal(db.clips[0].duration, 42.5);
  assert.ok(db.clips[0].hashtags.length >= 3);
  assert.deepEqual(burns, [['user-1', 3]]);
});

test('complete is idempotent: retry returns existing clip, no second burn', async () => {
  const { handlers, db, burns, outputs } = makeDeps();
  const planned = await planJob(handlers);
  outputs.set(planned.outputFileKey, 999);
  const first = res(); await handlers.complete(req({ videoId: planned.videoId }), first);
  const second = res(); await handlers.complete(req({ videoId: planned.videoId }), second);
  assert.equal(second.statusCode, 200);
  assert.equal(second.body.alreadyCompleted, true);
  assert.equal(second.body.creditsBurned, false);
  assert.equal(second.body.clipId, first.body.clipId);
  assert.equal(db.clips.length, 1);
  assert.deepEqual(burns, [['user-1', 3]]);
});

test('concurrent duplicate completes burn once and create one clip', async () => {
  const { handlers, db, burns, outputs } = makeDeps();
  const planned = await planJob(handlers);
  outputs.set(planned.outputFileKey, 999);
  const r1 = res(); const r2 = res();
  await Promise.all([
    handlers.complete(req({ videoId: planned.videoId }), r1),
    handlers.complete(req({ videoId: planned.videoId }), r2),
  ]);
  assert.equal(r1.statusCode, 200, JSON.stringify(r1.body));
  assert.equal(r2.statusCode, 200, JSON.stringify(r2.body));
  assert.equal([r1.body, r2.body].filter((b) => b.creditsBurned).length, 1);
  assert.equal(db.clips.length, 1);
  assert.deepEqual(burns, [['user-1', 3]]);
});

test('complete before upload: 409, no burn, stays draft; succeeds after upload', async () => {
  const { handlers, db, burns, outputs } = makeDeps();
  const planned = await planJob(handlers);
  const early = res();
  await handlers.complete(req({ videoId: planned.videoId }), early);
  assert.equal(early.statusCode, 409);
  assert.equal(early.body.code, 'output_not_uploaded');
  assert.equal(db.videos[0].status, 'draft');
  assert.equal(db.clips.length, 0);
  assert.deepEqual(burns, []);
  outputs.set(planned.outputFileKey, 0); // zero-byte object is not a real output
  const empty = res();
  await handlers.complete(req({ videoId: planned.videoId }), empty);
  assert.equal(empty.statusCode, 409);
  outputs.set(planned.outputFileKey, 5000);
  const done = res();
  await handlers.complete(req({ videoId: planned.videoId }), done);
  assert.equal(done.statusCode, 200);
  assert.deepEqual(burns, [['user-1', 3]]);
});

test('complete guards: missing id, other user, non-browser job, active job', async () => {
  const { handlers, db, burns, outputs } = makeDeps();
  const planned = await planJob(handlers);
  outputs.set(planned.outputFileKey, 5000);

  const noId = res(); await handlers.complete(req({}), noId);
  assert.equal(noId.statusCode, 400);

  const other = res(); await handlers.complete(req({ videoId: planned.videoId }, 'user-2'), other);
  assert.equal(other.statusCode, 404);

  db.videos.push({ id: 'server-job', user_id: 'user-1', status: 'draft', settings: { workflow: 'clips' }, file_key: 'uploads/x.mp4' });
  const notBrowser = res(); await handlers.complete(req({ videoId: 'server-job' }), notBrowser);
  assert.equal(notBrowser.statusCode, 400);
  assert.equal(notBrowser.body.code, 'not_browser_job');

  db.videos[0].status = 'processing';
  const active = res(); await handlers.complete(req({ videoId: planned.videoId }), active);
  assert.equal(active.statusCode, 409);
  assert.deepEqual(burns, []);
});

test('clip insert falls back when metadata columns are missing', async () => {
  const { handlers, db, burns, outputs } = makeDeps();
  db.failClipMetadataInsert = true;
  const planned = await planJob(handlers);
  outputs.set(planned.outputFileKey, 5000);
  const r = res();
  await handlers.complete(req({ videoId: planned.videoId }), r);
  assert.equal(r.statusCode, 200, JSON.stringify(r.body));
  assert.equal(db.clips.length, 1);
  assert.equal('description' in db.clips[0], false);
  assert.ok(db.videos[0].settings.clipMetadata[0].description);
  assert.deepEqual(burns, [['user-1', 3]]);
});

test('clip insert failure rolls back to draft so a retry can burn cleanly', async () => {
  const { handlers, db, burns, outputs } = makeDeps();
  const planned = await planJob(handlers);
  outputs.set(planned.outputFileKey, 5000);
  db.failClipInsert = true;
  const failed = res();
  await handlers.complete(req({ videoId: planned.videoId }), failed);
  assert.equal(failed.statusCode, 500);
  assert.equal(db.videos[0].status, 'draft');
  assert.deepEqual(burns, []);
  db.failClipInsert = false;
  const retry = res();
  await handlers.complete(req({ videoId: planned.videoId }), retry);
  assert.equal(retry.statusCode, 200);
  assert.deepEqual(burns, [['user-1', 3]]);
});

test('completed row missing its clip heals on retry without burning', async () => {
  const { handlers, db, burns, outputs } = makeDeps();
  const planned = await planJob(handlers);
  outputs.set(planned.outputFileKey, 5000);
  db.videos[0].status = 'completed';
  db.videos[0].settings.browserJob.creditsBurned = true;
  const r = res();
  await handlers.complete(req({ videoId: planned.videoId }), r);
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.alreadyCompleted, true);
  assert.equal(db.clips.length, 1);
  assert.deepEqual(burns, []);
});

test('verifyOutputExistsDefault matches exact object name and size', async () => {
  const storage = {
    from: (bucket) => {
      assert.equal(bucket, 'snipply-videos');
      return {
        list: async (dir, opts) => {
          assert.equal(dir, 'browser-outputs/user-1');
          assert.equal(opts.search, 'uuid-1.mp4');
          return { data: [{ name: 'uuid-1.mp4.part000', metadata: { size: 10 } },
            { name: 'uuid-1.mp4', metadata: { size: 777 } }], error: null };
        },
      };
    },
  };
  assert.deepEqual(
    await verifyOutputExistsDefault({ storage }, 'browser-outputs/user-1/uuid-1.mp4'),
    { exists: true, size: 777 });
  const empty = { storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) } };
  assert.deepEqual(
    await verifyOutputExistsDefault(empty, 'browser-outputs/user-1/nope.mp4'),
    { exists: false, size: 0 });
});

test('router wiring: plan = auth+turnstile+validate+usageLimit(3), complete = auth', () => {
  const routes = [];
  const fakeExpress = { Router: () => ({ post: (p, ...mw) => routes.push([p, mw]) }) };
  const auth = () => {}; const turnstile = () => {};
  const gateCosts = [];
  const usageLimit = (cost) => { gateCosts.push(cost); return () => {}; };
  const { deps } = makeDeps();
  createRouter({ ...deps, express: fakeExpress, auth, turnstile, usageLimit });
  assert.deepEqual(routes.map(([p]) => p), ['/plan', '/complete']);
  const planMw = routes[0][1];
  assert.equal(planMw[0], auth);
  assert.equal(planMw[1], turnstile);
  assert.equal(planMw.length, 5); // auth, turnstile, validate, gate, handler
  assert.deepEqual(gateCosts, [3]);
  const completeMw = routes[1][1];
  assert.equal(completeMw[0], auth);
  assert.equal(completeMw.length, 2); // auth + handler only, per contract
});

test('index.js mounts browser-jobs additively, old engine routes remain', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/index.js'), 'utf8');
  assert.match(src, /app\.use\('\/api\/browser-jobs', require\('\.\/routes\/browserJobs'\)\.createRouter\(\)\)/);
  assert.match(src, /app\.use\('\/api\/videos', require\('\.\/routes\/videos'\)\)/);
  assert.match(src, /app\.use\('\/api\/auto-edit', require\('\.\/routes\/autoEdit'\)\)/);
});
