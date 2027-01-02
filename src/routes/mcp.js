// Snipply remote MCP server (Streamable HTTP, stateless JSON-RPC 2.0).
// User-facing: MCP only. Internally reuses the api_keys table/credits:
// the bearer token is the MCP access token created in Settings > MCP.
const router = require('express').Router();
const supabase = require('../config/supabase');
const K = require('../services/apiKeys');

const TOOLS = [
  { name: 'snipply_usage', tool: null, title: 'Snipply credits & usage',
    description: 'Check your 100 free MCP credits/month: balance, costs, thumbnail limit (130/day on your own Cloudflare) and reset date. Costs 0 credits.',
    inputSchema: { type: 'object', properties: {} } },
  { name: 'snipply_ai_clipper', tool: 'clipper', title: 'AI Clipper — 10 strong clips',
    description: 'Plan an AI Clipper run: 10 strong clips from one long video, natural sentence start/end, captions, titles, hashtags. Costs 50 of 100 monthly credits. Rendering runs on your computer/agent following the returned plan.',
    inputSchema: { type: 'object', properties: { video_url: { type: 'string', description: 'Long video URL or local file path' }, caption_style: { type: 'string' }, clips: { type: 'number', description: 'Default 10' } } } },
  { name: 'snipply_add_captions', tool: 'captions', title: 'Add Captions',
    description: 'Plan adding animated Snipply captions to one separate video (not a clipped short). Costs 5 credits. Rendering runs on your computer/agent.',
    inputSchema: { type: 'object', properties: { video_url: { type: 'string' }, caption_style: { type: 'string' }, language: { type: 'string' } } } },
  { name: 'snipply_auto_edit', tool: 'auto-edit', title: 'Auto Edit',
    description: 'Plan one Auto Edit of a talking video: clean cuts, zoom, grade, vignette, captions, optional Motion Graphics. Costs 15 credits. Rendering runs on your computer/agent.',
    inputSchema: { type: 'object', properties: { video_url: { type: 'string' }, caption_style: { type: 'string' }, motion_graphics: { type: 'boolean', description: 'true = graphics/transitions/SFX, false = clean only' } } } },
  { name: 'snipply_reframe', tool: 'reframe', title: 'Reframing',
    description: 'Plan reframing one clip (9:16/16:9/1:1/4:5, face-centered). Costs 1 credit per clip. Rendering runs on your computer/agent.',
    inputSchema: { type: 'object', properties: { video_url: { type: 'string' }, ratio: { type: 'string', enum: ['9:16', '16:9', '1:1', '4:5'] }, layout: { type: 'string', enum: ['Fill', 'Fit', 'Split', 'Three', 'Four', 'ScreenShare', 'Gameplay'] } } } },
  { name: 'snipply_thumbnail', tool: 'thumbnail', title: 'Thumbnail Maker',
    description: 'Check Thumbnail Maker via MCP: 0 credits, up to 130/day, only if Cloudflare is set up in your Snipply account (your own Cloudflare). Returns setup status and remaining today.',
    inputSchema: { type: 'object', properties: { title: { type: 'string' }, description: { type: 'string' }, ratio: { type: 'string', enum: ['16:9', '9:16'] }, include_face: { type: 'boolean' } } } },
  { name: 'snipply_refund_failed_render', tool: null, title: 'Refund a failed local render',
    description: 'If a local/agent render fails, refund its credits once within 24h using the plan_token from the tool result.',
    inputSchema: { type: 'object', properties: { plan_token: { type: 'string' } }, required: ['plan_token'] } },
];

function planFor(tool, input = {}) {
  const base = { tool, run_where: 'user_computer_or_agent', server_does: 'validates MCP token + credits and returns this plan only; no heavy rendering on Snipply server', input };
  if (tool === 'clipper') return { ...base, output: '10 strong clips', steps: ['Download/open the long video locally', 'Transcribe locally (Whisper) with word timestamps', 'Pick 10 strongest moments, natural sentence start/end, varied lengths', 'Cut + reframe 9:16 face-centered locally with ffmpeg', 'Add chosen captions, title, hashtags, description per clip'] };
  if (tool === 'captions') return { ...base, output: '1 captioned video (separate video, not a clipped short)', steps: ['Transcribe locally with word timestamps', 'Apply selected Snipply caption style locally', 'Burn captions with ffmpeg/ASS, export MP4'] };
  if (tool === 'auto-edit') return { ...base, output: '1 Auto Edit video', motion_graphics: input.motion_graphics !== false && input.motionGraphics !== false, steps: ['Transcribe locally', 'Clean cuts, zoom, grade, vignette, captions locally', 'Motion Graphics ON: add graphics/transitions/SFX; OFF: clean cuts/captions/camera only', 'Export 9:16 MP4 locally'] };
  if (tool === 'reframe') return { ...base, output: '1 reframed clip', steps: ['Detect/track face locally', 'Crop to requested ratio/layout keeping face centered', 'Export MP4 locally with ffmpeg'] };
  return base;
}

const text = (obj, isError = false) => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }], isError });

async function callTool(row, name, args = {}) {
  const def = TOOLS.find((t) => t.name === name);
  if (!def) return text(`Unknown tool: ${name}`, true);
  if (name === 'snipply_usage') return text({ ...K.usage(row), monthly_credits: 100, note: '100 free MCP credits/month. When they finish, they reset on the same date next month from your start date.' });
  if (name === 'snipply_refund_failed_render') {
    const p = K.verifyPlan(args.plan_token, row);
    if (!p) return text('Invalid/expired plan_token', true);
    const refunded = row.refunded_plans || [];
    if (refunded.includes(p.nonce)) return text('Already refunded', true);
    const u = K.usage(row);
    const updated = await K.patch(row, { credits_used: Math.max(0, u.credits_used - p.cost), credits_month: K.month(), cycle_start: u.cycle_start, refunded_plans: [...refunded, p.nonce].slice(-50) });
    return text({ refunded: p.cost, usage: K.usage(updated) });
  }
  if (def.tool === 'thumbnail') {
    const u = K.usage(row);
    if (u.thumbnails_remaining <= 0) return text('Thumbnail limit reached: 130/day on your own Cloudflare.', true);
    const { data: cf } = await supabase.from('cloudflare_keys').select('id').eq('user_id', row.user_id).maybeSingle();
    if (!cf) return text('Set up Cloudflare in your Snipply account first (Settings > MCP). Thumbnails use your own Cloudflare, up to 130/day, 0 credits.', true);
    return text({ ok: true, credits_charged: 0, thumbnails_remaining_today: u.thumbnails_remaining, input: args, note: 'Cloudflare is set up. Generate in Snipply Thumbnail Maker or locally with your own Cloudflare token; generation is not proxied through Snipply server.' });
  }
  const burned = await K.burn(row, def.tool);
  if (!burned) { const u = K.usage(row); return text(`MCP credits used for this month. They reset on ${u.reset_date} (same date next month from your start date). Balance: ${u.credits_balance}/100.`, true); }
  const plan = K.signPlan(burned, def.tool);
  return text({ ok: true, credits_charged: K.COSTS[def.tool], usage: K.usage(burned), plan_token: plan.plan_token, plan: planFor(def.tool, args), if_local_render_fails: 'Call snipply_refund_failed_render with plan_token within 24h for a one-time refund' });
}

const hits = new Map();
function rateLimited(id) { const now = Date.now(); const a = (hits.get(id) || []).filter((t) => now - t < 60000); if (a.length >= 60) return true; a.push(now); hits.set(id, a); return false; }

// OAuth is required for the MCP transport itself (GET + POST, including
// initialize). Answering initialize without auth made ChatGPT classify the
// connector as "No sign-in required", then tools/call failed. Unauthenticated
// requests get 401 + WWW-Authenticate pointing at the protected-resource
// metadata so clients discover OAuth sign-in from the start (MCP auth spec).
const RESOURCE_METADATA = 'https://snipply-backend-production.up.railway.app/.well-known/oauth-protected-resource/mcp/v1';
function unauthorized(res, id = null) {
  res.set('WWW-Authenticate', `Bearer resource_metadata="${RESOURCE_METADATA}", scope="mcp"`);
  return res.status(401).json({ jsonrpc: '2.0', id, error: { code: -32001, message: 'Unauthorized: sign in to Snipply to connect (OAuth). Connector URL: https://snipply-backend-production.up.railway.app/mcp/v1', data: { sign_in: 'Required (Snipply account)', page: 'https://snipplytools.vercel.app/mcp', protected_resource_metadata: RESOURCE_METADATA } } });
}
async function authedRow(req) {
  const raw = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '') || req.headers['x-snipply-key'];
  return raw ? K.byKey(raw) : null;
}

router.get('/', async (req, res) => {
  const row = await authedRow(req).catch(() => null);
  if (!row) return unauthorized(res);
  // Authenticated but no server-initiated SSE stream: stateless JSON only.
  res.set('Allow', 'POST');
  return res.status(405).json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Method not allowed: POST JSON-RPC to this endpoint. Info: https://snipplytools.vercel.app/mcp' } });
});


const SETUP = `Set up Snipply (MCP) for this user. Do it yourself, step by step:

1. Connector URL (Streamable HTTP): https://snipply-backend-production.up.railway.app/mcp/v1
2. Add it as a custom connector / MCP server named exactly "Snipply" (normal Snipply logo: https://snipplytools.vercel.app/favicon.svg). Sign-in required: OAuth discovery at https://snipply-backend-production.up.railway.app/.well-known/oauth-protected-resource/mcp/v1 — the user just signs in to their Snipply account and approves. No token paste.
3. Only if your agent cannot do OAuth sign-in: ask the user for an MCP token from https://snipplytools.vercel.app/settings#mcp and use header Authorization: Bearer <token>. Never invent a token.
4. Verify with snipply_usage and show the user their credits.
5. Tools: snipply_ai_clipper (50 credits, 10 strong clips), snipply_add_captions (5/video), snipply_auto_edit (15), snipply_thumbnail (0, up to 130/day on user's own Cloudflare), snipply_reframe (1/clip), snipply_usage, snipply_refund_failed_render.
6. 100 free credits/month. When credits finish, tell the user the reset date from snipply_usage (same date next month from their start date). Rendering runs on the user's computer/agent following the tool plan.
Human guide: https://snipplytools.vercel.app/mcp
`;
router.get('/setup.txt', (req, res) => res.type('text/plain').send(SETUP));
router.get('/setup', (req, res) => res.type('text/plain').send(SETUP));
router.get('/manifest.json', (req, res) => res.json({ name: 'Snipply', title: 'Snipply', logo: 'https://snipplytools.vercel.app/favicon.svg', icon: 'https://snipplytools.vercel.app/favicon.svg', mcp_url: 'https://snipply-backend-production.up.railway.app/mcp/v1', transport: 'streamable-http', auth: { type: 'oauth', sign_in: 'Required (Snipply account)', protected_resource_metadata: 'https://snipply-backend-production.up.railway.app/.well-known/oauth-protected-resource/mcp/v1', authorization_server: 'https://snipply-backend-production.up.railway.app' }, setup_command: 'Set up Snipply from https://snipplytools.vercel.app/mcp', setup_text: 'https://snipply-backend-production.up.railway.app/mcp/setup.txt', tools: TOOLS.map((t) => t.name), monthly_credits: 100, costs: K.COSTS }));

router.post('/', async (req, res) => {
  const msg = req.body || {};
  const id = msg.id ?? null;
  const reply = (result) => res.json({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => res.json({ jsonrpc: '2.0', id, error: { code, message } });
  try {
    const row = await authedRow(req);
    if (!row) return unauthorized(res, id);
    if (rateLimited(row.id)) return fail(-32002, 'Rate limit: 60 requests/minute');
    if (msg.method === 'initialize') return reply({
      protocolVersion: msg.params?.protocolVersion || '2025-03-26',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'Snipply', title: 'Snipply', version: '1.0.0', icons: [{ src: 'https://snipplytools.vercel.app/favicon.svg', mimeType: 'image/svg+xml' }] },
      instructions: 'Snipply MCP: AI Clipper, Add Captions, Auto Edit, Thumbnail Maker and Reframing for any AI agent. 100 free credits/month; rendering runs on the user computer/agent following the returned plan.',
    });
    if (msg.method === 'notifications/initialized' || msg.method === 'notifications/cancelled') return res.status(202).end();
    if (msg.method === 'ping') return reply({});
    if (msg.method === 'tools/list') return reply({ tools: TOOLS.map(({ name, title, description, inputSchema }) => ({ name, title, description, inputSchema })) });
    if (msg.method === 'tools/call') return reply(await callTool(row, msg.params?.name, msg.params?.arguments || {}));
    return fail(-32601, `Method not found: ${msg.method}`);
  } catch (e) { return fail(-32603, e.message || 'Internal error'); }
});

module.exports = router;
module.exports.TOOLS = TOOLS;
module.exports.callTool = callTool;
