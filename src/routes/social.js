// BYOK auto-posting, scheduling + analytics via Zernio, with ONE full
// read-write key per user. The legacy `purpose` parameter ("posting" /
// "analytics") is still accepted for old frontend calls, but it no longer
// selects a different key: status, saving, deleting, posting and analytics
// all use the same zernio_keys row. Existing rows encrypted as JSON
// {posting, analytics} are migrated in code (posting preferred, analytics
// kept as an auth-failure fallback; see services/zernioKey.js), while new
// saves store the single key as a plain string. Each user brings their OWN key
// (free: 2 connected accounts, unlimited uploads; 3rd account is paid by the
// user to Zernio). Snipply pays $0 and never uses a shared key.
//
// Key safety: the key is validated with Zernio, then stored AES-256-GCM
// encrypted in public.zernio_keys (RLS on, no client policies — only this
// backend's service role can touch it). The encryption key is derived from
// the server-only SUPABASE_SERVICE_ROLE_KEY. The raw key is never returned
// to the browser, never logged, and only decrypted in memory to call Zernio.
const router = require('express').Router();
const crypto = require('crypto');
const auth = require('../middleware/auth');
const supabase = require('../config/supabase');
const { getSignedUrl } = require('../services/storage');
const { parseStoredZernioKeys, isZernioAuthError, withZernioKeyFallback } = require('../services/zernioKey');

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

const PURPOSES = ['posting', 'analytics'];
// Kept only so old clients that send ?purpose=... still get a familiar echo
// in responses. It never selects a different key any more.
const cleanPurpose = (v) => (PURPOSES.includes(v) ? v : 'posting');
const hint = (k) => (k ? `…${k.slice(-4)}` : undefined);

// Decrypt the one row into ordered key candidates: [preferred, fallback?].
// New/plain rows yield one candidate. Legacy {posting, analytics} rows yield
// posting first and analytics second, so either old key works for every
// feature and neither is discarded until the user saves or deletes.
function keyCandidatesFromRow(row) {
  if (!row) return [];
  return parseStoredZernioKeys(decrypt(row));
}

async function saveKey(userId, apiKey, accounts) {
  const enc = encrypt(apiKey);
  return supabase.from('zernio_keys').upsert({
    user_id: userId, ...enc,
    key_hint: hint(apiKey) || '',
    ...(accounts ? { accounts } : {}),
    updated_at: new Date().toISOString(),
  }, { onConflict: 'user_id' });
}

// Status: connected? key hint (last 4 only) + connected IG/TikTok/YouTube
// accounts. Same answer for purpose=posting and purpose=analytics.
router.get('/zernio/status', auth, async (req, res) => {
  try {
    const purpose = cleanPurpose(req.query.purpose);
    const row = await getKeyRow(req.user.id);
    const candidates = keyCandidatesFromRow(row);
    if (!candidates.length) return res.json({ connected: false, purpose, accounts: [], connectedAccounts: [] });
    let accounts = Array.isArray(row.accounts) ? row.accounts : [];
    let apiKey = candidates[0];
    try {
      const resolved = await withZernioKeyFallback(candidates, (key) => fetchAccounts(key));
      apiKey = resolved.apiKey;
      accounts = resolved.result;
      await supabase.from('zernio_keys').update({ accounts, key_hint: hint(apiKey) || '', updated_at: new Date().toISOString() }).eq('user_id', req.user.id);
    } catch { /* keep cached accounts if Zernio is briefly unreachable */ }
    res.json({ connected: true, purpose, keyHint: hint(apiKey), accounts, connectedAccounts: accounts });
  } catch (err) {
    res.status(500).json({ error: 'Could not load social status' });
  }
});

// Save + validate the user's own Zernio key. Saving from either the Social
// accounts page (purpose=posting) or the Analytics page (purpose=analytics)
// updates the same single key and replaces any legacy pair.
router.post('/zernio/key', auth, async (req, res) => {
  try {
    const purpose = cleanPurpose(req.body?.purpose);
    const apiKey = String(req.body?.apiKey || '').trim();
    if (apiKey.length < 10 || apiKey.length > 300) return res.status(400).json({ error: 'Paste your Zernio API key first.' });
    let accounts;
    try {
      await zernio(apiKey, '/auth/verify');
      accounts = await fetchAccounts(apiKey);
    } catch (err) {
      return res.status(400).json({ error: 'Zernio did not accept that key. Copy it again from zernio.com/dashboard/api-keys.' });
    }
    const { error } = await saveKey(req.user.id, apiKey, accounts);
    if (error) return res.status(500).json({ error: 'Could not save your key securely. Try again.' });
    res.json({ connected: true, purpose, keyHint: hint(apiKey), accounts, connectedAccounts: accounts });
  } catch {
    res.status(500).json({ error: 'Could not save your key. Try again.' });
  }
});

// Deleting from either page removes the user's one Zernio key entirely.
router.delete('/zernio/key', auth, async (req, res) => {
  try {
    const purpose = cleanPurpose(req.query.purpose || req.body?.purpose);
    const { error } = await supabase.from('zernio_keys').delete().eq('user_id', req.user.id);
    if (error) return res.status(500).json({ error: 'Could not remove your Zernio key. Try again.' });
    res.json({ connected: false, purpose, accounts: [], connectedAccounts: [] });
  } catch {
    res.status(500).json({ error: 'Could not remove your Zernio key. Try again.' });
  }
});

// Post or schedule one of the user's clips to their connected accounts.
// Uses the same single Zernio key as analytics/status (legacy analytics-only
// keys therefore work here too). Body: { clipId, accountIds: [], caption,
// title?, scheduledFor?, timezone? }
router.post('/zernio/post', auth, async (req, res) => {
  try {
    const { clipId, accountIds, caption, title, scheduledFor, timezone } = req.body || {};
    if (!clipId || !Array.isArray(accountIds) || accountIds.length === 0) {
      return res.status(400).json({ error: 'Pick a clip and at least one account.' });
    }
    const row = await getKeyRow(req.user.id);
    const candidates = keyCandidatesFromRow(row);
    if (!candidates.length) return res.status(400).json({ error: 'Connect your Zernio key first on Social accounts.' });

    const { data: clip } = await supabase.from('clips').select('*').eq('id', clipId).eq('user_id', req.user.id).maybeSingle();
    if (!clip?.file_key) return res.status(404).json({ error: 'Clip not found.' });

    const { result } = await withZernioKeyFallback(candidates, async (apiKey) => {
      const accounts = await fetchAccounts(apiKey);
      const chosen = accounts.filter((a) => accountIds.includes(a.id));
      if (chosen.length === 0) {
        const err = new Error('Those accounts are not connected in your Zernio. Reconnect them in Zernio, then refresh.');
        err.status = 400;
        throw err;
      }

      // Upload the clip file into the user's Zernio media so scheduled posts
      // never depend on a Snipply signed URL expiring. Fetched inside the
      // attempt so a legacy-key fallback never reuses a consumed stream.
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
      return { ok: true, scheduled: Boolean(scheduledFor), post: post?.data || post, platforms: chosen.map((a) => a.platform), accounts, connectedAccounts: accounts };
    });
    res.json(result);
  } catch (err) {
    res.status(err.status && err.status < 500 ? 400 : 502).json({ error: err.message || 'Posting failed. Try again.' });
  }
});

// Analytics: real Zernio metrics for the user's own connected accounts,
// using the same single Zernio key as posting/status (legacy posting-only
// keys therefore work here too). Always returns the connected accounts list
// as both `accounts` (existing clients) and `connectedAccounts`.
// GET /v2/metrics/posts (views/likes/comments/shares/saves/reach/impressions/
// engagementRate; null = platform does not report it) + followers from
// GET /v2/metrics/accounts. No fake numbers: totals sum only reported values.
const METRIC_KEYS = ['views', 'likes', 'comments', 'shares', 'saves', 'reach', 'impressions', 'clicks'];
router.get('/zernio/analytics', auth, async (req, res) => {
  try {
    const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    const row = await getKeyRow(req.user.id);
    const candidates = keyCandidatesFromRow(row);
    if (!candidates.length) {
      return res.json({ connected: false, days, accounts: [], connectedAccounts: [], posts: [], daily: [], platforms: [], totals: null });
    }
    const { result } = await withZernioKeyFallback(candidates, async (apiKey) => {
      const keyHint = hint(apiKey);
      const accounts = await fetchAccounts(apiKey).catch((err) => {
        // Let a legacy second key be tried on auth rejection; for a transient
        // Zernio failure keep the cached connected-accounts list.
        if (isZernioAuthError(err)) throw err;
        return Array.isArray(row.accounts) ? row.accounts : [];
      });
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
      return { connected: true, keyHint, days, accounts: accountRows, connectedAccounts: accountRows, posts, daily, platforms, totals };
    });
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: 'Could not load analytics from Zernio. Try again in a minute.' });
  }
});

module.exports = router;
