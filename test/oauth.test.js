const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs');
// supabase client is constructed at require time; give it dummy env (no calls in these tests)
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-secret';
const { _test } = require('../src/routes/oauth');

test('oauth discovery + endpoints wired', () => {
  const s = fs.readFileSync('src/routes/oauth.js', 'utf8');
  for (const p of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-authorization-server', '/oauth/register', '/oauth/authorize', '/oauth/approve', '/oauth/token']) assert.ok(s.includes(p), p);
  assert.match(s, /S256/); assert.match(s, /access_denied/);
  const i = fs.readFileSync('src/index.js', 'utf8'); assert.match(i, /routes\/oauth/);
  const m = fs.readFileSync('src/routes/mcp.js', 'utf8'); assert.match(m, /WWW-Authenticate/); assert.match(m, /oauth-protected-resource\/mcp\/v1/); assert.match(m, /scope="mcp"/);
  // Auth must be checked before initialize, else ChatGPT sees no sign-in.
  assert.ok(m.indexOf('authedRow(req)') < m.indexOf("msg.method === 'initialize'"), 'auth before initialize');
  assert.match(s, /oauth-protected-resource\/mcp\/v1/);
});

test('signed client + pkce validation', () => {
  const client_id = _test.pack({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], client_name: 'Claude' });
  const verifier = 'test-verifier-1234567890-abcdefghijklmnopqrstuv';
  const ok = _test.validateAuthorize({ client_id, response_type: 'code', redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_challenge: _test.s256(verifier), code_challenge_method: 'S256' });
  assert.equal(ok.client.client_name, 'Claude');
  assert.ok(_test.validateAuthorize({ client_id, response_type: 'code', redirect_uri: 'https://evil.example/cb', code_challenge: 'x', code_challenge_method: 'S256' }).error);
  assert.ok(_test.validateAuthorize({ client_id: 'bogus.sig', response_type: 'code', redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_challenge: 'x', code_challenge_method: 'S256' }).error);
  assert.equal(_test.validRedirect('https://claude.ai/cb'), true);
  assert.equal(_test.validRedirect('http://localhost:8080/cb'), true);
  assert.equal(_test.validRedirect('http://evil.example/cb'), false);
  assert.equal(_test.unpack(_test.pack({ a: 1 })).a, 1);
  assert.equal(_test.unpack('tampered.sig'), null);
});
