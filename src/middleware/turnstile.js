// Cloudflare Turnstile verification for clip-starting endpoints.
// Sends x-turnstile-token header (obtained by the frontend per request).
// If TURNSTILE_SECRET_KEY is not set, verification is skipped with a warning
// (local dev). When set, missing/invalid tokens are rejected.

let warned = false;

async function verifyTurnstile(token, ip) {
  const body = new URLSearchParams({ secret: (process.env.TURNSTILE_SECRET_KEY || '').trim(), response: token });
  if (ip) body.append('remoteip', ip);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body,
      signal: ctrl.signal,
    });
    const json = await res.json();
    return json.success === true;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = async function turnstile(req, res, next) {
  const secret = (process.env.TURNSTILE_SECRET_KEY || '').trim();
  if (!secret) {
    if (!warned) {
      console.error('[turnstile] TURNSTILE_SECRET_KEY not set — bot protection DISABLED. Create a free Turnstile widget (Cloudflare dashboard > Turnstile) for snipplytools.vercel.app and set TURNSTILE_SITE_KEY + TURNSTILE_SECRET_KEY; enforcement turns on automatically.');
      warned = true;
    }
    return next();
  }

  const token = req.headers['x-turnstile-token'] || (req.body && req.body['turnstile-token']);
  if (!token || typeof token !== 'string') {
    return res.status(403).json({ error: 'Human verification required — missing Turnstile token' });
  }

  try {
    const ok = await verifyTurnstile(token, req.ip);
    if (!ok) {
      return res.status(403).json({ error: 'Human verification failed — please try again' });
    }
    return next();
  } catch (err) {
    console.error('[turnstile] siteverify error:', err.message);
    return res.status(503).json({ error: 'Human verification is unavailable — try again shortly' });
  }
};
