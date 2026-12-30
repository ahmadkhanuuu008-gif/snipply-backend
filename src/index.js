const express = require('express');
const app = express();
require('dotenv').config();

// Trust only loopback/hop proxies for req.ip (Cloudflare tunnel XFF is
// trusted; direct-exposed XFF spoofing is not)
app.set('trust proxy', 'loopback');

const corsMiddleware = require('./middleware/cors');
const rateLimitMiddleware = require('./middleware/rateLimit');

app.use(corsMiddleware);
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

// Start the video processing worker (BullMQ consumer) in this process
try {
  require('./workers/videoWorker');
  console.log('Video worker started (queue: video-processing)');
} catch (err) {
  console.error('Failed to start video worker:', err.message);
}

// Health check (root + /health for Railway/Render default healthchecks)
app.get('/', (req, res) => {
  res.json({ status: 'ok', service: 'snipply-backend' });
});

app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'snipply-backend' });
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
app.listen(PORT, () => {
  console.log(`Snipply backend running on port ${PORT}`);
});

module.exports = app;