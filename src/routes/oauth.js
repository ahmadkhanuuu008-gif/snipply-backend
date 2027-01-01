// Snipply MCP OAuth 2.1 (authorization code + PKCE + dynamic client
// registration), so Claude/ChatGPT custom connectors connect with the
// Connector URL only: paste URL -> Connect -> sign in to Snipply -> done.
// No token paste for the user. The issued access token is a normal
// api_keys row (100 MCP credits/month), shown in Settings > MCP and
// revocable there. Clients/codes are HMAC-signed (stateless, survive
// restarts); auth codes are single-use via an in-memory nonce set.
const router = require('express').Router();
const crypto = require('crypto');
const auth = require('../middleware/auth');
const supabase = require('../config/supabase');
const K = require('../services/apiKeys');

const BASE = 'https://snipply-backend-production.up.railway.app';
const FRONTEND = 'https://snipplytools.vercel.app';
const SCOPES = ['mcp'];
const secret = () => process.env.SUPABASE_SERVICE_ROLE_KEY || 'snipply-dev-secret';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const sign = (body) => crypto.createHmac('sha256', secret()).update(body).digest('base64url');
const pack = (o) => { const b = b64(o); return `${b}.${sign(b)}`; };
function unpack(s) {
  try {
    const [b, sig] = String(s || '').split('.');
    if (!b || !sig || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(sign(b)))) return null;
    return JSON.parse(Buffer.from(b, 'base64url'));
  } catch { return null; }
}
const s256 = (v) => crypto.createHash('sha256').update(v).digest('base64url');

function validRedirect(uri) {
  try {
    const u = new URL(uri);
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  } catch { return false; }
}

// --- discovery (mounted at /.well-known/* and /oauth/*) ---
const resourceMetadata = (req, res) => res.json({
  resource: req.path.endsWith('/oauth-protected-resource/mcp') ? `${BASE}/mcp` : `${BASE}/mcp/v1`,
  authorization_servers: [BASE],
  scopes_supported: SCOPES,
  bearer_methods_supported: ['header'],
  resource_name: 'Snipply',
  resource_documentation: `${FRONTEND}/mcp`,
});
const asMetadata = (req, res) => res.json({
  issuer: BASE,
  authorization_endpoint: `${BASE}/oauth/authorize`,
  token_endpoint: `${BASE}/oauth/token`,
  registration_endpoint: `${BASE}/oauth/register`,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'],
  scopes_supported: SCOPES,
  service_documentation: `${FRONTEND}/mcp`,
});
router.get('/.well-known/oauth-protected-resource', resourceMetadata);
router.get('/.well-known/oauth-protected-resource/mcp', resourceMetadata);
router.get('/.well-known/oauth-protected-resource/mcp/v1', resourceMetadata);
router.get('/.well-known/oauth-authorization-server', asMetadata);
router.get('/.well-known/openid-configuration', asMetadata);

// --- dynamic client registration (RFC 7591) ---
router.post('/oauth/register', (req, res) => {
  const uris = req.body?.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || !uris.every(validRedirect)) {
    return res.status(400).json({ error: 'invalid_redirect_uri', error_description: 'redirect_uris must be https (or http://localhost)' });
  }
  const client = { redirect_uris: uris.slice(0, 10), client_name: String(req.body?.client_name || 'AI agent').slice(0, 80), iat: Math.floor(Date.now() / 1000) };
  res.status(201).json({
    client_id: pack(client),
    client_id_issued_at: client.iat,
    redirect_uris: client.redirect_uris,
    client_name: client.client_name,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    scope: 'mcp',
  });
});

function validateAuthorize(q) {
  const client = unpack(q.client_id);
  if (!client) return { error: 'Unknown client. Register first (dynamic client registration).' };
  if (q.response_type !== 'code') return { error: 'response_type must be code' };
  if (!client.redirect_uris.includes(q.redirect_uri)) return { error: 'redirect_uri does not match the registered client' };
  if (!q.code_challenge || q.code_challenge_method !== 'S256') return { error: 'PKCE S256 code_challenge is required' };
  return { client };
}

// Agent sends the user here; we hand off to the Snipply sign-in/consent page.
router.get('/oauth/authorize', (req, res) => {
  const v = validateAuthorize(req.query);
  if (v.error) return res.status(400).type('html').send(`<h1>Snipply</h1><p>${v.error}</p>`);
  const qs = new URLSearchParams(req.query).toString();
  res.redirect(`${FRONTEND}/mcp/authorize?${qs}`);
});

// Consent page (signed in with Supabase JWT) approves or denies.
router.post('/oauth/approve', auth, (req, res) => {
  const q = req.body || {};
  const v = validateAuthorize(q);
  if (v.error) return res.status(400).json({ error: v.error });
  const back = new URL(q.redirect_uri);
  if (q.state) back.searchParams.set('state', q.state);
  if (q.decision !== 'approve') {
    back.searchParams.set('error', 'access_denied');
    return res.json({ redirect_url: back.toString() });
  }
  const code = pack({
    user_id: req.user.id, client_id: q.client_id, client_name: v.client.client_name,
    redirect_uri: q.redirect_uri, challenge: q.code_challenge, scope: 'mcp',
    nonce: crypto.randomUUID(), exp: Date.now() + 10 * 60 * 1000,
  });
  back.searchParams.set('code', code);
  res.json({ redirect_url: back.toString() });
});

const usedNonces = new Map(); // nonce -> expiry (single-use codes)
function burnNonce(nonce, exp) {
  const now = Date.now();
  for (const [n, e] of usedNonces) if (e < now) usedNonces.delete(n);
  if (usedNonces.has(nonce)) return false;
  usedNonces.set(nonce, exp);
  return true;
}

async function issueTokens(userId, clientName, clientId) {
  const { data: active } = await supabase.from('api_keys').select('id,name,created_at')
    .eq('user_id', userId).is('revoked_at', null).order('created_at', { ascending: true });
  const rows = active || [];
  // Keep the max-3 rule: retire oldest connector tokens to make room.
  let excess = rows.length - 2;
  for (const r of rows) {
    if (excess <= 0) break;
    if (String(r.name).startsWith('MCP · ')) {
      await supabase.from('api_keys').update({ revoked_at: new Date().toISOString() }).eq('id', r.id);
      excess -= 1;
    }
  }
  if (excess > 0) return { error: 'Maximum 3 active MCP tokens. Revoke one in Snipply Settings > MCP, then connect again.' };
  const raw = 'snip_live_' + crypto.randomBytes(24).toString('base64url');
  const { data, error } = await supabase.from('api_keys').insert({
    user_id: userId, name: `MCP · ${clientName}`.slice(0, 60), key_hash: K.hash(raw),
    key_prefix: raw.slice(0, 16) + '…' + raw.slice(-4), credits_month: K.month(), thumb_day: K.day(),
  }).select('id').single();
  if (error) return { error: 'Could not create MCP token' };
  return {
    access_token: raw, token_type: 'Bearer', expires_in: 30 * 24 * 3600, scope: 'mcp',
    refresh_token: pack({ user_id: userId, client_id: clientId, client_name: clientName, key_id: data.id, exp: Date.now() + 90 * 24 * 3600 * 1000 }),
  };
}

router.post('/oauth/token', async (req, res) => {
  const b = req.body || {};
  const bad = (error, desc) => res.status(400).json({ error, error_description: desc });
  try {
    if (b.grant_type === 'authorization_code') {
      const c = unpack(b.code);
      if (!c || c.exp < Date.now()) return bad('invalid_grant', 'Code expired or invalid. Connect again.');
      if (b.client_id && b.client_id !== c.client_id) return bad('invalid_grant', 'client_id mismatch');
      if (b.redirect_uri && b.redirect_uri !== c.redirect_uri) return bad('invalid_grant', 'redirect_uri mismatch');
      if (!b.code_verifier || s256(b.code_verifier) !== c.challenge) return bad('invalid_grant', 'PKCE verification failed');
      if (!burnNonce(c.nonce, c.exp)) return bad('invalid_grant', 'Code already used');
      const t = await issueTokens(c.user_id, c.client_name || 'AI agent', c.client_id);
      if (t.error) return bad('invalid_grant', t.error);
      return res.json(t);
    }
    if (b.grant_type === 'refresh_token') {
      const r = unpack(b.refresh_token);
      if (!r || r.exp < Date.now()) return bad('invalid_grant', 'Refresh token expired. Connect again.');
      if (r.key_id) await supabase.from('api_keys').update({ revoked_at: new Date().toISOString() }).eq('id', r.key_id);
      const t = await issueTokens(r.user_id, r.client_name || 'AI agent', r.client_id);
      if (t.error) return bad('invalid_grant', t.error);
      return res.json(t);
    }
    return bad('unsupported_grant_type', 'Use authorization_code or refresh_token');
  } catch (e) { return res.status(500).json({ error: 'server_error', error_description: e.message }); }
});

module.exports = router;
module.exports._test = { pack, unpack, s256, validRedirect, validateAuthorize };
