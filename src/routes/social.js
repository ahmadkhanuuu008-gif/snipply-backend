// BYOK auto-posting, scheduling + analytics via Zernio, with SEPARATE keys
// per purpose: posting (post now), scheduler (scheduled posts), analytics.
// Stored as one encrypted JSON {posting,scheduler,analytics} in the existing
// zernio_keys row (see services/zernioKey.js). Legacy plain-string keys count
// as all three purposes; legacy {posting,analytics} rows keep working.
// Each user brings their OWN keys; Snipply pays $0, never a shared key.
//
// Key safety: keys are validated with Zernio, then stored AES-256-GCM
// encrypted in public.zernio_keys (RLS on, no client policies — only this
// backend's service role can touch it). Raw keys are never returned to the
// browser (last-4 hint only), never logged, decrypted only to call Zernio.
const router = require('express').Router();
const crypto = require('crypto');
const auth = require('../middleware/auth');
const supabase = require('../config/supabase');
const { getSignedUrl } = require('../services/storage');
const { PURPOSES, isPurpose, resolvePurposeKey, zernioKeyStatus, anyZernioKey,
  setPurposeKey, removePurposeKey, missingPurposeMessage } = require('../services/zernioKey');

const ZERNIO = 'https://api.zernio.com/v2';
const PLATFORMS = ['instagram', 'tiktok', 'youtube'];

function encKey() {
  const secret = process.env.ZERNIO_ENCRYPTION_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  return crypto.createHash('sha256').update(`snipply-zernio:${secret}`).digest();
}
function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return { ciphertext: ct.toString('base64'), iv: iv.toString('base64'), auth_tag: cipher.getAuthTag().toString('base64') };
}
function decrypt(row) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', encKey(), Buffer.from(row.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(row.auth_tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(row.ciphertext, 'base64')), decipher.final()]).toString('utf8');
}

async function zernio(apiKey, path, init = {}) {
  const res = await fetch(`${ZERNIO}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
    signal: AbortSignal.timeout(30000),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = body?.error?.message || body?.message || body?.error || `Zernio request failed (${res.status})`;
    const err = new Error(typeof msg === 'string' ? msg : `Zernio request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return body;
}

function cleanAccounts(data) {
  const list = Array.isArray(data?.data) ? data.data : Array.isArray(data?.accounts) ? data.accounts : [];
  return list
    .filter((a) => PLATFORMS.includes(String(a.platform || '').toLowerCase()))
    .map((a) => ({
      id: a.id || a._id,
      platform: String(a.platform).toLowerCase(),
      username: a.username || a.displayName || '',
      displayName: a.displayName || null,
      profilePicture: a.profilePicture || null,
      status: a.status || (a.needsReconnection ? 'needs_reconnection' : 'connected'),
      needsReconnection: Boolean(a.needsReconnection),
    }))
    .filter((a) => a.id);
}

async function fetchAccounts(apiKey) {
  return cleanAccounts(await zernio(apiKey, '/accounts?limit=100'));
}

async function getKeyRow(userId) {
  const { data } = await supabase.from('zernio_keys').select('*').eq('user_id', userId).maybeSingle();
  return data || null;
}

const hint = (k) => (k ? `…${k.slice(-4)}` : undefined);
const plainFromRow = (row) => (row ? decrypt(row) : null);

// Persist an already-serialized stored value (JSON purpose map), encrypted.
async function saveStored(userId, storedPlain, accounts, hintKey) {
  const enc = encrypt(storedPlain);
  return supabase.from('zernio_keys').upsert({
    user_id: userId, ...enc,
    key_hint: hint(hintKey) || '',
    ...(accounts ? { accounts } : {}),
    updated_at: new Date().toISOString(),
  }, { onConflict: 'user_id' });
}

// Status: per-purpose keys {posting| scheduler|analytics:{connected,keyHint}}
// plus legacy connected/keyHint/accounts for existing clients. Accounts are
// fetched with the first connected purpose key (posting, then scheduler,
// then analytics).
router.get('/zernio/status', auth, async (req, res) => {
  try {
    const purpose = isPurpose(req.query.purpose) ? req.query.purpose : 'posting';
    const row = await getKeyRow(req.user.id);
    const plain = plainFromRow(row);
    const keys = zernioKeyStatus(plain);
    const apiKey = anyZernioKey(plain);
    if (!apiKey) return res.json({ connected: false, purpose, keys, accounts: [], connectedAccounts: [] });
    let accounts = Array.isArray(row.accounts) ? row.accounts : [];
    try {
      accounts = await fetchAccounts(apiKey);
      await supabase.from('zernio_keys').update({ accounts, key_hint: hint(apiKey) || '', updated_at: new Date().toISOString() }).eq('user_id', req.user.id);
    } catch { /* keep cached accounts if Zernio is briefly unreachable */ }
    res.json({ connected: true, purpose, keys, keyHint: hint(apiKey), accounts, connectedAccounts: accounts });
  } catch (err) {
    res.status(500).json({ error: 'Could not load social status' });
  }
});

// Save + validate ONE purpose key: POST {purpose: posting|scheduler|
// analytics, apiKey}. Only that purpose changes; the other keys stay.
// No purpose = posting (old clients).
router.post('/zernio/key', auth, async (req, res) => {
  try {
    const purpose = req.body?.purpose === undefined ? 'posting' : req.body.purpose;
    if (!isPurpose(purpose)) return res.status(400).json({ error: `purpose must be one of: ${PURPOSES.join(', ')}` });
    const apiKey = String(req.body?.apiKey || '').trim();
    if (apiKey.length < 10 || apiKey.length > 300) return res.status(400).json({ error: 'Paste your Zernio API key first.' });
    let accounts;
    try {
      await zernio(apiKey, '/auth/verify');
      accounts = await fetchAccounts(apiKey);
    } catch (err) {
      return res.status(400).json({ error: 'Zernio did not accept that key. Copy it again from zernio.com/dashboard/api-keys.' });
    }
    const row = await getKeyRow(req.user.id);
    const stored = setPurposeKey(plainFromRow(row), purpose, apiKey);
    const { error } = await saveStored(req.user.id, stored, accounts, anyZernioKey(stored));
    if (error) return res.status(500).json({ error: 'Could not save your key securely. Try again.' });
    res.json({ connected: true, purpose, keys: zernioKeyStatus(stored), keyHint: hint(apiKey), accounts, connectedAccounts: accounts });
  } catch {
    res.status(500).json({ error: 'Could not save your key. Try again.' });
  }
});

// DELETE ?purpose=posting|scheduler|analytics removes ONLY that purpose;
// no purpose removes the whole row (legacy clients).
router.delete('/zernio/key', auth, async (req, res) => {
  try {
    const purpose = req.query.purpose || req.body?.purpose;
    if (purpose !== undefined && !isPurpose(purpose)) {
      return res.status(400).json({ error: `purpose must be one of: ${PURPOSES.join(', ')}` });
    }
    const row = await getKeyRow(req.user.id);
    if (!row) return res.json({ connected: false, purpose: purpose || null, keys: zernioKeyStatus(null), accounts: [], connectedAccounts: [] });
    if (!purpose) {
      const { error } = await supabase.from('zernio_keys').delete().eq('user_id', req.user.id);
      if (error) return res.status(500).json({ error: 'Could not remove your Zernio key. Try again.' });
      return res.json({ connected: false, purpose: null, keys: zernioKeyStatus(null), accounts: [], connectedAccounts: [] });
    }
    const stored = removePurposeKey(plainFromRow(row), purpose);
    if (!stored) {
      const { error } = await supabase.from('zernio_keys').delete().eq('user_id', req.user.id);
      if (error) return res.status(500).json({ error: 'Could not remove your Zernio key. Try again.' });
      return res.json({ connected: false, purpose, keys: zernioKeyStatus(null), accounts: [], connectedAccounts: [] });
    }
    const accounts = Array.isArray(row.accounts) ? row.accounts : [];
    const { error } = await saveStored(req.user.id, stored, accounts, anyZernioKey(stored));
    if (error) return res.status(500).json({ error: 'Could not remove your Zernio key. Try again.' });
    res.json({ connected: true, purpose, keys: zernioKeyStatus(stored), accounts, connectedAccounts: accounts });
  } catch {
    res.status(500).json({ error: 'Could not remove your Zernio key. Try again.' });
  }
});

// Post or schedule one of the user's clips. Post-now uses the POSTING key,
// scheduled posts use the SCHEDULER key (legacy plain key serves both).
// Body: { clipId, accountIds: [], caption, title?, scheduledFor?, timezone? }
router.post('/zernio/post', auth, async (req, res) => {
  try {
    const { clipId, accountIds, caption, title, scheduledFor, timezone } = req.body || {};
    if (!clipId || !Array.isArray(accountIds) || accountIds.length === 0) {
      return res.status(400).json({ error: 'Pick a clip and at least one account.' });
    }
    const purpose = scheduledFor ? 'scheduler' : 'posting';
    const row = await getKeyRow(req.user.id);
    const apiKey = resolvePurposeKey(plainFromRow(row), purpose);
    if (!apiKey) return res.status(400).json({ error: missingPurposeMessage(purpose), missingPurpose: purpose });

    const { data: clip } = await supabase.from('clips').select('*').eq('id', clipId).eq('user_id', req.user.id).maybeSingle();
    if (!clip?.file_key) return res.status(404).json({ error: 'Clip not found.' });

    const result = await (async (apiKey) => {
      const accounts = await fetchAccounts(apiKey);
      const chosen = accounts.filter((a) => accountIds.includes(a.id));
      if (chosen.length === 0) {
        const err = new Error('Those accounts are not connected in your Zernio. Reconnect them in Zernio, then refresh.');
        err.status = 400;
        throw err;
      }

      // Upload the clip file into the user's Zernio media so scheduled posts
      // never depend on a Snipply signed URL expiring. Fetched inside the
      // attempt so a retry never reuses a consumed stream.
      const signedUrl = await getSignedUrl(clip.file_key, 3600);
      const fileRes = await fetch(signedUrl, { signal: AbortSignal.timeout(120000) });
      if (!fileRes.ok || !fileRes.body) {
        const err = new Error('Could not read your clip file. Try again.');
        err.status = 502;
        throw err;
      }
      const filename = `${(clip.title || 'snipply-clip').replace(/[^\w-]+/g, '_').slice(0, 60)}.mp4`;
      const start = await zernio(apiKey, '/media/uploads', {
        method: 'POST',
        headers: { 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({ filename, contentType: 'video/mp4', size: Number(fileRes.headers.get('content-length')) || undefined }),
      });
      const put = await fetch(start.uploadUrl, {
        method: 'PUT', body: fileRes.body, duplex: 'half',
        headers: { 'Content-Type': 'video/mp4' }, signal: AbortSignal.timeout(300000),
      });
      if (!put.ok) {
        const err = new Error('Uploading the clip to Zernio failed. Try again.');
        err.status = 502;
        throw err;
      }
      const done = await zernio(apiKey, `/media/uploads/${encodeURIComponent(start.id)}/complete`, {
        method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: '{}',
      });
      const mediaUrl = done.url || start.url;

      const post = await zernio(apiKey, '/posts', {
        method: 'POST',
        headers: { 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify({
          content: String(caption || clip.title || '').slice(0, 2200),
          title: String(title || clip.title || 'Snipply clip').slice(0, 100),
          mediaItems: [{ type: 'video', url: mediaUrl, filename }],
          platforms: chosen.map((a) => ({ platform: a.platform, accountId: a.id })),
          ...(scheduledFor ? { scheduledFor, timezone: timezone || 'UTC' } : { publishNow: true }),
        }),
      });
      return { ok: true, scheduled: Boolean(scheduledFor), purpose, post: post?.data || post, platforms: chosen.map((a) => a.platform), accounts, connectedAccounts: accounts };
    })(apiKey);
    res.json(result);
  } catch (err) {
    res.status(err.status && err.status < 500 ? 400 : 502).json({ error: err.message || 'Posting failed. Try again.' });
  }
});

// Analytics: real Zernio metrics using the ANALYTICS key only (legacy plain
// key serves it too). Always returns the connected accounts list
// as both `accounts` (existing clients) and `connectedAccounts`.
// GET /v2/metrics/posts (views/likes/comments/shares/saves/reach/impressions/
// engagementRate; null = platform does not report it) + followers from
// GET /v2/metrics/accounts. No fake numbers: totals sum only reported values.
const METRIC_KEYS = ['views', 'likes', 'comments', 'shares', 'saves', 'reach', 'impressions', 'clicks'];
router.get('/zernio/analytics', auth, async (req, res) => {
  try {
    const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    const row = await getKeyRow(req.user.id);
    const plain = plainFromRow(row);
    const apiKey = resolvePurposeKey(plain, 'analytics');
    if (!apiKey) {
      return res.json({ connected: false, missingPurpose: 'analytics', error: missingPurposeMessage('analytics'),
        keys: zernioKeyStatus(plain), days, accounts: [], connectedAccounts: [], posts: [], daily: [], platforms: [], totals: null });
    }
    const result = await (async (apiKey) => {
      const keyHint = hint(apiKey);
      const accounts = await fetchAccounts(apiKey).catch(() => (Array.isArray(row.accounts) ? row.accounts : []));
      if (!accounts.length) {
        return { connected: true, keyHint, days, accounts: [], connectedAccounts: [], posts: [], daily: [], platforms: [], totals: null };
      }
      const to = new Date(); const from = new Date(Date.now() - (days - 1) * 86400000);
      const iso = (d) => d.toISOString().slice(0, 10);
      const ids = accounts.map((a) => a.id).join(',');
      let postsRaw;
      try {
        const body = await zernio(apiKey, `/metrics/posts?accountId=${encodeURIComponent(ids)}&fromDate=${iso(from)}&toDate=${iso(to)}&limit=100&include=post&sort=engagement-desc`);
        postsRaw = Array.isArray(body?.data) ? body.data : [];
      } catch (err) {
        if (err.status === 402) {
          return { connected: true, keyHint, days, accounts, connectedAccounts: accounts, posts: [], daily: [], platforms: [], totals: null, analyticsAvailable: false };
        }
        throw err;
      }
      // Followers (best effort; analytics still works without it)
      const followers = {};
      try {
        const fb = await zernio(apiKey, `/metrics/accounts?accountId=${encodeURIComponent(ids)}&metrics=followers&fromDate=${iso(from)}&toDate=${iso(to)}&granularity=day`);
        for (const r of (Array.isArray(fb?.data) ? fb.data : [])) {
          if (r?.accountId && typeof r?.metrics?.followers === 'number') followers[r.accountId] = r.metrics.followers;
        }
      } catch { /* followers optional */ }
      const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
      const posts = postsRaw.map((p) => {
        const m = p.metrics || {};
        const metrics = {};
        for (const k of METRIC_KEYS) metrics[k] = num(m[k]);
        metrics.engagement = num(m.engagement) ?? ['likes', 'comments', 'shares', 'saves'].reduce((s, k) => s + (metrics[k] || 0), 0);
        metrics.engagementRate = num(m.engagementRate);
        const post = p.post || {};
        return {
          id: p.externalPostId || p.postId || null, platform: String(p.platform || '').toLowerCase(),
          accountId: p.accountId || null, url: p.platformPostUrl || post.url || null,
          publishedAt: p.publishedAt || post.publishedAt || null, syncStatus: p.syncStatus || null,
          title: String(post.title || post.content || post.text || '').slice(0, 140) || null,
          thumbnail: post.thumbnail || post.media?.[0]?.thumbnail || post.mediaItems?.[0]?.thumbnail || null,
          metrics,
        };
      });
      const sum = (list, k) => { const vs = list.map((p) => p.metrics[k]).filter((v) => v !== null); return vs.length ? vs.reduce((a, b) => a + b, 0) : null; };
      const totals = {}; for (const k of [...METRIC_KEYS, 'engagement']) totals[k] = sum(posts, k);
      totals.posts = posts.length;
      totals.followers = Object.values(followers).length ? Object.values(followers).reduce((a, b) => a + b, 0) : null;
      const dailyMap = {};
      for (const p of posts) {
        const d = (p.publishedAt || '').slice(0, 10); if (!d) continue;
        dailyMap[d] = dailyMap[d] || { date: d, views: 0, engagement: 0, posts: 0 };
        dailyMap[d].views += p.metrics.views || 0; dailyMap[d].engagement += p.metrics.engagement || 0; dailyMap[d].posts += 1;
      }
      const daily = [];
      for (let i = days - 1; i >= 0; i--) { const d = iso(new Date(Date.now() - i * 86400000)); daily.push(dailyMap[d] || { date: d, views: 0, engagement: 0, posts: 0 }); }
      const platforms = PLATFORMS.map((platform) => {
        const list = posts.filter((p) => p.platform === platform);
        return { platform, posts: list.length, views: sum(list, 'views'), engagement: sum(list, 'engagement'), likes: sum(list, 'likes') };
      }).filter((p) => accounts.some((a) => a.platform === p.platform));
      const accountRows = accounts.map((a) => {
        const list = posts.filter((p) => p.accountId === a.id);
        return { ...a, followers: followers[a.id] ?? null, posts: list.length, views: sum(list, 'views'), engagement: sum(list, 'engagement') };
      });
      return { connected: true, keyHint, keys: zernioKeyStatus(plain), days, accounts: accountRows, connectedAccounts: accountRows, posts, daily, platforms, totals };
    })(apiKey);
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: 'Could not load analytics from Zernio. Try again in a minute.' });
  }
});

module.exports = router;
