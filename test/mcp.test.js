const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs');
test('mcp tools + jsonrpc + auth', () => {
  const s = fs.readFileSync('src/routes/mcp.js', 'utf8');
  for (const t of ['snipply_usage','snipply_ai_clipper','snipply_add_captions','snipply_auto_edit','snipply_thumbnail','snipply_reframe']) assert.match(s, new RegExp(t));
  assert.match(s, /tools\/list/); assert.match(s, /tools\/call/); assert.match(s, /initialize/);
  assert.match(s, /Authorization: Bearer/); assert.match(s, /MCP credits used for this month/);
  assert.doesNotMatch(s, /API key/);
  const i = fs.readFileSync('src/index.js', 'utf8'); assert.match(i, /app\.use\('\/mcp'/);
});
