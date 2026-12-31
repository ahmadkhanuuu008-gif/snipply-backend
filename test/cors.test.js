// Run: node test/cors.test.js  (no network, no DB)
// Regression: clip-starting POSTs send x-turnstile-token. If CORS preflight
// does not allow that header, the browser blocks the request before it
// reaches the server and the frontend shows "Couldn't reach Snipply".
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const corsSrc = fs.readFileSync(path.join(__dirname, '../src/middleware/cors.js'), 'utf8');
for (const header of ['Content-Type', 'Authorization', 'x-turnstile-token', 'x-asset-kind', 'x-filename']) {
  assert.ok(corsSrc.includes(`'${header}'`), `CORS allowedHeaders must include ${header}`);
}
assert.ok(corsSrc.includes('https://snipplytools.vercel.app'), 'production origin allowed');

const videosSrc = fs.readFileSync(path.join(__dirname, '../src/routes/videos.js'), 'utf8');
assert.ok(/limits:\s*\{\s*fileSize:\s*MAX_UPLOAD_BYTES/.test(videosSrc), 'multer file-size limit set');
assert.ok(videosSrc.includes('LIMIT_FILE_SIZE'), 'oversize upload returns JSON 413');

const indexSrc = fs.readFileSync(path.join(__dirname, '../src/index.js'), 'utf8');
assert.ok(/requestTimeout\s*=\s*30 \* 60 \* 1000/.test(indexSrc), 'long upload request timeout set');

console.log('cors tests: all passed');
