const express = require('express');
const app = express();
require('dotenv').config();
// Trim stray whitespace/newlines from env values (pasted keys often carry them;
// a leading space in TURNSTILE_SITE_KEY broke the frontend widget).
for (const k of Object.keys(process.env)) {
  if (typeof process.env[k] === 'string') process.env[k] = process.env[k].trim();
}

// Trust only loopback/hop proxies for req.ip (Cloudflare tunnel XFF is
// trusted; direct-exposed XFF spoofing is not)
app.set('trust proxy', 'loopback');

const corsMiddleware = require('./middleware/cors');
const rateLimitMiddleware = require('./middleware/rateLimit');

app.use(corsMiddleware);
app.use('/api/thumbnails', express.json({ limit: '3mb' })); // face photo data URL
// Browser Whisper transcripts (word timestamps) ride in process requests.
app.use('/api/videos', express.json({ limit: '5mb' }));
app.use('/api/auto-edit', express.json({ limit: '5mb' }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(rateLimitMiddleware);

// Routes
app.use('/api/auth', require('./routes/auth'));
app.use('/api/config', require('./routes/config'));
app.use('/api/videos', require('./routes/videos'));
app.use('/api/clips', require('./routes/clips'));
app.use('/api/stats', require('./routes/stats'));
app.use('/api/assets', require('./routes/assets'));
app.use('/api/brand-kit', require('./routes/brandKit'));
app.use('/api/auto-edit', require('./routes/autoEdit'));
app.use('/api/social', require('./routes/social'));
app.use('/api/thumbnails', require('./routes/thumbnails'));
app.use('/api/reframe', require('./routes/reframe'));
// Private co-founder analytics (view-only, allowlisted emails, no nav link)
app.use('/api/admin-analytics', require('./routes/adminAnalytics'));
app.use('/api', require('./routes/apiKeys'));
app.use('/api/referral', require('./routes/referral'));
app.use('/mcp/v1', require('./routes/mcp'));
app.use('/mcp', require('./routes/mcp'));
// MCP OAuth discovery + sign-in connect (Claude/ChatGPT custom connectors)
app.use(require('./routes/oauth'));

// Start the video processing worker (BullMQ consumer) in this process
try {
  require('./workers/videoWorker');
  console.log('Video worker started (queue: video-processing)');
} catch (err) {
  console.error('Failed to start video worker:', err.message);
}

// Health: fail loud, never fake-ok. Processing needs GROQ_API_KEY (Whisper
// transcription); without it the API looks alive but every job dies.
function healthPayload() {
  const groq = !!process.env.GROQ_API_KEY;
  const turnstile = !!(process.env.TURNSTILE_SECRET_KEY && process.env.TURNSTILE_SITE_KEY);
  return {
    // Browser Whisper is primary transcription (unlimited, user device);
    // Groq is fallback for links/library/failed browser runs.
    status: 'ok',
    service: 'snipply-backend',
    processing_ready: true,
    transcription_primary: 'browser-whisper',
    checks: {
      groq_api_key: groq ? 'set' : 'MISSING — video processing will fail',
      turnstile: turnstile ? 'enforced' : 'not configured — bot protection off',
      admin_secret: process.env.ADMIN_SECRET_KEY ? 'set' : 'MISSING — admin reset disabled',
      // Auto Edit agent pool: providers + key counts per agent, never values.
      autoedit_agents: require('./services/autoEditAgents').agentPoolSummary(),
      xkiro: require('./services/xkiro').xkiroSummary(),
      storage: require('./services/storage').storageSummary(),
      model_routing: require('./services/modelRouting').routingSummary(),
      job_fields: require('./services/jobRecord').jobSummary(),
      mediapipe_reframe: require('./services/reframe').mediaPipeStatus(),
    },
  };
}
if (!process.env.GROQ_API_KEY) console.error('[startup] GROQ_API_KEY MISSING — worker cannot transcribe; /health reports degraded and /health/ready returns 503');
if (!(process.env.TURNSTILE_SECRET_KEY && process.env.TURNSTILE_SITE_KEY)) console.error('[startup] Turnstile keys missing — bot protection OFF until TURNSTILE_SITE_KEY + TURNSTILE_SECRET_KEY are set');

app.get('/', (req, res) => { res.json(healthPayload()); });
app.get('/health', (req, res) => { res.json(healthPayload()); });
// Readiness: 503 when processing cannot work, for platform healthchecks.
app.get('/health/ready', (req, res) => {
  const h = healthPayload();
  res.status(h.processing_ready ? 200 : 503).json(h);
});

// Real caption styles the backend can burn (frontend picker should use these)
app.get('/api/caption-styles', (req, res) => {
  const { listCaptionStyles, listCaptionFonts, listCaptionAnimations } = require('./services/captionStyles');
  const { CAPTION_LANGUAGES } = require('./services/captionTranslate');
  res.json({
    styles: listCaptionStyles(),
    fonts: listCaptionFonts(),
    animations: listCaptionAnimations(),
    languages: CAPTION_LANGUAGES,
  });
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

// Error handler
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ error: 'Internal server error' });
});

// Hugging Face Spaces (Docker) requires port 7860; keep 3001 as local fallback
const PORT = process.env.PORT || 7860;
const server = app.listen(PORT, () => {
  console.log(`Snipply backend running on port ${PORT}`);
});
// Large uploads (up to 400MB) on slow connections can take far longer than
// Node's default 5-minute request timeout; a killed socket mid-upload looks
// like "Couldn't reach Snipply" in the browser. Allow 30 minutes per request.
server.requestTimeout = 30 * 60 * 1000;
server.headersTimeout = 65 * 1000;
server.keepAliveTimeout = 65 * 1000;
server.timeout = 0;

module.exports = app;