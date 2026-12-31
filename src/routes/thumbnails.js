// AI thumbnail maker via Cloudflare Workers AI (FLUX.1 Schnell), BYOK:
// each user pastes their OWN Cloudflare Account ID + Workers AI API token
// on the Thumbnail Generator page. Free Workers AI = 10,000 Neurons/day
// per Cloudflare account (~130 FLUX images/day at 1024x576, 6 steps for accuracy),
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


// Clean-room template styles learned from reference thumbnail patterns
// (composition only — never copy faces, brands, characters or text).
const THUMB_STYLES = {
  viral: 'Viral creator style: one huge focal subject on the right with an exaggerated shocked or excited expression, bold object center-left, clean saturated background, strong rim light and glow, empty left-middle space for the title.',
  vs: 'Versus split style: two opposing subjects in profile facing each other from left and right edges, dramatic diagonal split down the middle, dark background, huge empty center space for a short title, intense rivalry mood.',
  cinematic: 'Cinematic game style: moody dark scene, one character large on one side lit by a single dramatic light, deep shadows, fog or glow accent in one neon color, empty opposite side for the title, film-poster composition.',
  blocky: 'Blocky voxel game style: chunky pixel/block characters in a row facing camera, center character biggest, dark game world background with warm fire glow, empty top and bottom bands for title text.',
  product: 'Product arrow style: product stack or hero product large in the center with a big curved white arrow pointing at it, excited creator space on the right, vivid purple-blue gradient background, empty top-left for the title.',
  stickman: 'Minimal stickman style: one simple hand-drawn black stick figure with a clear worried or happy expression on a plain warm paper background, one small red accent object, lots of empty space top and bottom for title text, no other clutter.',
  beforeafter: 'Before-after split style: frame split in two halves, left side dull and wrong version of the subject, right side bright and fixed version, simple flat background colors, dashed guide arrows, empty top band for the title.',
  anime: 'Anime split style: two anime-style original characters, dark shadow version on the left with glowing eyes and bright hero version on the right, split red and teal lighting, empty bottom-center space for the title.',
  minimal: 'Minimal scenic style: wide beautiful landscape, one tiny human figure in the center distance, calm sky with huge empty space for a short elegant title, soft natural light, very clean and uncluttered.',
  zerohero: 'Zero-to-hero split style: left half bright white with a small humble object, right half dark black with the upgraded premium version, strong contrast between halves, empty top band for the title.',
  news: 'News crash style: serious person portrait large on the right, red downward zigzag arrow and dark red chart background on the left, dramatic newspaper mood, empty left space for the title, no readable words in the image.',
  space: 'Space glow style: one huge glowing planet or cosmic object filling the right side, deep black space background, blue neon glow, empty lower-left space for a huge title.',
  luxury: 'Luxury split style: person split down the middle with two different expressions, one side fiery with money and sparks, other side bright yellow with luxury bags and watch floating, maximalist rich composition, center face huge.',
  hero: 'Product hero style: one premium product floating large in the lower center with glowing light trails and reflections, dark futuristic studio background, empty top-left and top-right corners for title text.',
};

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
    const prompt = String(req.body?.prompt || '').trim().slice(0, 1200);
    const title = String(req.body?.title || '').trim().slice(0, 80);
    const vertical = req.body?.ratio === '9:16';
    const faceIncluded = req.body?.faceIncluded === true;
    const style = THUMB_STYLES[req.body?.style] ? req.body.style : 'viral';
    if (!prompt) return res.status(400).json({ error: 'Describe your thumbnail first.' });
    const creds = await getCreds(req.user.id);
    if (!creds) return res.status(400).json({ error: 'Connect Cloudflare first: paste your Account ID and Workers AI token above.', code: 'cloudflare_not_connected' });
    // User scene FIRST and verbatim (models weight early tokens): subject,
    // action, colors and setting must match exactly; style rules after.
    // Title is added later by the frontend canvas, so the image itself
    // must stay text-free with clear space where the title will sit.
    const shape = vertical ? 'vertical 9:16 YouTube Shorts thumbnail, tall portrait composition' : 'wide 16:9 YouTube thumbnail';
    const titleSpace = vertical
      ? 'Keep the top area simple, darker and uncluttered as empty space for a big title added later; main subject large in the lower two thirds, pointing or looking up toward the title.'
      : 'Person or main subject large on the right side, pointing or looking toward the object in the center-left; keep the left-middle simple, darker and uncluttered as empty space for a big title added later.';
    const faceSpace = faceIncluded
      ? (vertical ? ' Leave the lower-right corner area clear and simple: the creator face photo will be placed there later, so do not put another close-up face there.' : ' Leave the right side clear and simple: the creator face photo will be placed there later, so do not put another close-up face there.')
      : '';
    const fullPrompt = `${prompt}. Follow this description exactly: same subject, same action and pose, same colors, same setting and background, nothing extra added and nothing important removed. Clean professional ${shape}, one bold simple subject, high contrast, vibrant but accurate colors, sharp focus, clear readable shapes at small size. ${THUMB_STYLES[style]} ${titleSpace}${faceSpace} Title will be added later as huge readable 2-4 words, so keep that title space truly empty. Absolutely no text, no words, no letters, no numbers, no captions, no watermark, no logo, no border.`;
    const call = (body) => fetch(`https://api.cloudflare.com/client/v4/accounts/${creds.accountId}/ai/run/${MODEL}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${creds.apiToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(120000),
    });
    let cf = await call({ prompt: fullPrompt, steps: 6, width: vertical ? 576 : 1024, height: vertical ? 1024 : 576 });
    let body = await cf.json().catch(() => null);
    if (!cf.ok || !body?.result?.image) {
      // Some accounts/models reject size params — retry plain.
      cf = await call({ prompt: fullPrompt, steps: 6 });
      body = await cf.json().catch(() => null);
    }
    if (!cf.ok || !body?.result?.image) {
      const msg = body?.errors?.[0]?.message || '';
      const quota = /quota|neuron|limit|exceeded/i.test(msg) || cf.status === 429;
      return res.status(quota ? 429 : 502).json({
        error: quota
          ? 'Your free Cloudflare limit for today is finished (10,000 Neurons/day, about 130 thumbnails). It resets at 00:00 UTC.'
          : 'Cloudflare could not generate that image. Check your token has Workers AI permission, then try again.',
      });
    }
    res.json({ image: `data:image/jpeg;base64,${body.result.image}`, model: MODEL, source: creds.source, ratio: vertical ? '9:16' : '16:9', style });
  } catch { res.status(500).json({ error: 'Thumbnail generation failed. Try again.' }); }
});

module.exports = router;
