// BYOK auto-posting via Zernio. Each user brings their OWN Zernio API key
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

// Status: connected? key hint (last 4 only) + connected IG/TikTok/YouTube accounts.
router.get('/zernio/status', auth, async (req, res) => {
  try {
    const row = await getKeyRow(req.user.id);
    if (!row) return res.json({ connected: false, accounts: [] });
    let accounts = Array.isArray(row.accounts) ? row.accounts : [];
    try {
      accounts = await fetchAccounts(decrypt(row));
      await supabase.from('zernio_keys').update({ accounts, updated_at: new Date().toISOString() }).eq('user_id', req.user.id);
    } catch { /* keep cached accounts if Zernio is briefly unreachable */ }
    res.json({ connected: true, keyHint: row.key_hint, accounts });
  } catch (err) {
    res.status(500).json({ error: 'Could not load social status' });
  }
});

// Save + validate the user's own Zernio key.
router.post('/zernio/key', auth, async (req, res) => {
  try {
    const apiKey = String(req.body?.apiKey || '').trim();
    if (apiKey.length < 10 || apiKey.length > 300) return res.status(400).json({ error: 'Paste your Zernio API key first.' });
    let accounts;
    try {
      await zernio(apiKey, '/auth/verify');
      accounts = await fetchAccounts(apiKey);
    } catch (err) {
      return res.status(400).json({ error: 'Zernio did not accept that key. Copy it again from zernio.com/dashboard/api-keys.' });
    }
    const enc = encrypt(apiKey);
    const { error } = await supabase.from('zernio_keys').upsert({
      user_id: req.user.id, ...enc, key_hint: `…${apiKey.slice(-4)}`, accounts,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'user_id' });
    if (error) return res.status(500).json({ error: 'Could not save your key securely. Try again.' });
    res.json({ connected: true, keyHint: `…${apiKey.slice(-4)}`, accounts });
  } catch {
    res.status(500).json({ error: 'Could not save your key. Try again.' });
  }
});

router.delete('/zernio/key', auth, async (req, res) => {
  await supabase.from('zernio_keys').delete().eq('user_id', req.user.id);
  res.json({ connected: false, accounts: [] });
});

// Post or schedule one of the user's clips to their connected accounts.
// Body: { clipId, accountIds: [], caption, title?, scheduledFor?, timezone? }
router.post('/zernio/post', auth, async (req, res) => {
  try {
    const { clipId, accountIds, caption, title, scheduledFor, timezone } = req.body || {};
    if (!clipId || !Array.isArray(accountIds) || accountIds.length === 0) {
      return res.status(400).json({ error: 'Pick a clip and at least one account.' });
    }
    const row = await getKeyRow(req.user.id);
    if (!row) return res.status(400).json({ error: 'Connect your Zernio key first on Social accounts.' });
    const apiKey = decrypt(row);
    const accounts = await fetchAccounts(apiKey);
    const chosen = accounts.filter((a) => accountIds.includes(a.id));
    if (chosen.length === 0) return res.status(400).json({ error: 'Those accounts are not connected in your Zernio. Reconnect them in Zernio, then refresh.' });

    const { data: clip } = await supabase.from('clips').select('*').eq('id', clipId).eq('user_id', req.user.id).maybeSingle();
    if (!clip?.file_key) return res.status(404).json({ error: 'Clip not found.' });

    // Upload the clip file into the user's Zernio media so scheduled posts
    // never depend on a Snipply signed URL expiring.
    const signedUrl = await getSignedUrl(clip.file_key, 3600);
    const fileRes = await fetch(signedUrl, { signal: AbortSignal.timeout(120000) });
    if (!fileRes.ok || !fileRes.body) return res.status(502).json({ error: 'Could not read your clip file. Try again.' });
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
    if (!put.ok) return res.status(502).json({ error: 'Uploading the clip to Zernio failed. Try again.' });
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
    res.json({ ok: true, scheduled: Boolean(scheduledFor), post: post?.data || post, platforms: chosen.map((a) => a.platform) });
  } catch (err) {
    res.status(err.status && err.status < 500 ? 400 : 502).json({ error: err.message || 'Posting failed. Try again.' });
  }
});

module.exports = router;
