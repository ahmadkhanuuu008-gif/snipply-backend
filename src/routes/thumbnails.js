// AI thumbnail maker via Cloudflare Workers AI (FLUX.1 Schnell), BYOK:
// each user pastes their OWN Cloudflare Account ID + Workers AI API token
// on the Thumbnail Generator page. Free Workers AI = 10,000 Neurons/day
// per Cloudflare account (~173 FLUX images/day at 1024x576, 4 steps),
// shared across that user's own use — not unlimited, not per Snipply user
// unless they bring their own key. Snipply pays $0.
//
// Key safety mirrors social.js: AES-256-GCM encrypted in
// public.cloudflare_keys (RLS on, no client policies), raw token never
// returned/logged. Optional shared fallback: CLOUDFLARE_ACCOUNT_ID +
// CLOUDFLARE_API_TOKEN env on Railway (used only when user has no key).
const router = require('express').Router();
const crypto = require('crypto');
const auth = require('../middleware/auth');
const supabase = require('../config/supabase');

const MODEL = '@cf/black-forest-labs/flux-1-schnell';
const hint = (k) => (k ? `…${k.slice(-4)}` : undefined);

function encKey() {
  const secret = process.env.CLOUDFLARE_ENCRYPTION_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  return crypto.createHash('sha256').update(`snipply-cloudflare:${secret}`).digest();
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

async function getCreds(userId) {
  const { data } = await supabase.from('cloudflare_keys').select('*').eq('user_id', userId).maybeSingle();
  if (data) {
    try { const p = JSON.parse(decrypt(data)); if (p.accountId && p.apiToken) return { ...p, source: 'user', row: data }; } catch {}
  }
  if (process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN) {
    return { accountId: process.env.CLOUDFLARE_ACCOUNT_ID, apiToken: process.env.CLOUDFLARE_API_TOKEN, source: 'shared' };
  }
  return null;
}

router.get('/status', auth, async (req, res) => {
  try {
    const creds = await getCreds(req.user.id);
    if (!creds) return res.json({ connected: false });
    res.json({ connected: true, source: creds.source, keyHint: hint(creds.apiToken), accountHint: hint(creds.accountId) });
  } catch { res.status(500).json({ error: 'Could not load thumbnail status' }); }
});

// Save + validate the user's own Cloudflare credentials.
router.post('/key', auth, async (req, res) => {
  try {
    const accountId = String(req.body?.accountId || '').trim();
    const apiToken = String(req.body?.apiToken || '').trim();
    if (!/^[a-f0-9]{32}$/i.test(accountId)) return res.status(400).json({ error: 'Paste your Cloudflare Account ID (32 characters, from the Cloudflare dashboard right sidebar).' });
    if (apiToken.length < 20 || apiToken.length > 300) return res.status(400).json({ error: 'Paste your Cloudflare Workers AI API token.' });
    // Validate token is active.
    const verify = await fetch('https://api.cloudflare.com/client/v4/user/tokens/verify', {
      headers: { Authorization: `Bearer ${apiToken}` }, signal: AbortSignal.timeout(20000),
    }).catch(() => null);
    const vbody = verify ? await verify.json().catch(() => null) : null;
    if (!verify?.ok || vbody?.result?.status !== 'active') {
      return res.status(400).json({ error: 'Cloudflare did not accept that token. Create a Workers AI token and paste it again.' });
    }
    const enc = encrypt(JSON.stringify({ accountId, apiToken }));
    const { error } = await supabase.from('cloudflare_keys').upsert({
      user_id: req.user.id, ...enc, key_hint: hint(apiToken), account_hint: hint(accountId),
      updated_at: new Date().toISOString(),
    }, { onConflict: 'user_id' });
    if (error) return res.status(500).json({ error: 'Could not save your token securely. Try again.' });
    res.json({ connected: true, source: 'user', keyHint: hint(apiToken), accountHint: hint(accountId) });
  } catch { res.status(500).json({ error: 'Could not save your token. Try again.' }); }
});

router.delete('/key', auth, async (req, res) => {
  await supabase.from('cloudflare_keys').delete().eq('user_id', req.user.id);
  res.json({ connected: false });
});

// Generate one clean YouTuber-style thumbnail background (16:9).
router.post('/generate', auth, async (req, res) => {
  try {
    const prompt = String(req.body?.prompt || '').trim().slice(0, 1500);
    if (!prompt) return res.status(400).json({ error: 'Describe your thumbnail first.' });
    const creds = await getCreds(req.user.id);
    if (!creds) return res.status(400).json({ error: 'Connect Cloudflare first: paste your Account ID and Workers AI token above.', code: 'cloudflare_not_connected' });
    const fullPrompt = `Clean professional YouTube thumbnail background, wide 16:9 composition, bold simple subject, high contrast, vibrant colors, sharp focus, empty space on one side for big title text, no text, no words, no letters, no watermark, no logo. ${prompt}`;
    const call = (body) => fetch(`https://api.cloudflare.com/client/v4/accounts/${creds.accountId}/ai/run/${MODEL}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${creds.apiToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(120000),
    });
    let cf = await call({ prompt: fullPrompt, steps: 4, width: 1024, height: 576 });
    let body = await cf.json().catch(() => null);
    if (!cf.ok || !body?.result?.image) {
      // Some accounts/models reject size params — retry plain.
      cf = await call({ prompt: fullPrompt, steps: 4 });
      body = await cf.json().catch(() => null);
    }
    if (!cf.ok || !body?.result?.image) {
      const msg = body?.errors?.[0]?.message || '';
      const quota = /quota|neuron|limit|exceeded/i.test(msg) || cf.status === 429;
      return res.status(quota ? 429 : 502).json({
        error: quota
          ? 'Your free Cloudflare limit for today is finished (10,000 Neurons/day, about 173 thumbnails). It resets at 00:00 UTC.'
          : 'Cloudflare could not generate that image. Check your token has Workers AI permission, then try again.',
      });
    }
    res.json({ image: `data:image/jpeg;base64,${body.result.image}`, model: MODEL, source: creds.source });
  } catch { res.status(500).json({ error: 'Thumbnail generation failed. Try again.' }); }
});

module.exports = router;
