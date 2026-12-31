const cors = require('cors');

// FRONTEND_URL supports comma-separated origins, e.g.
// "https://snipplyhq.vercel.app,https://snipply-frontend-wivs.vercel.app"
const frontendOrigins = (process.env.FRONTEND_URL || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

module.exports = cors({
  origin: [
    ...frontendOrigins,
    'https://snipplytools.vercel.app',
    // Separate co-founder analytics site (view-only, allowlisted emails).
    'https://snipply-cofounder-analytics.vercel.app',
    'https://snipply-cofounder-snipply-founder.vercel.app',
    'http://localhost:5173',
    'http://localhost:3000',
    'http://localhost:7860'
  ],
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  // Every custom header the frontend sends must be listed here, or the
  // browser blocks the request at preflight and fetch() throws before it
  // reaches the server ("Couldn't reach Snipply"). x-turnstile-token is
  // sent on clip-starting POSTs; x-asset-kind/x-filename on asset uploads.
  allowedHeaders: ['Content-Type', 'Authorization', 'x-turnstile-token', 'x-asset-kind', 'x-filename'],
  maxAge: 86400
});
