const router = require('express').Router();

// Public, non-sensitive frontend config (no auth needed)
router.get('/', (req, res) => {
  res.json({
    turnstile_site_key: (process.env.TURNSTILE_SITE_KEY || '').trim() || null,
    turnstile_enabled: !!((process.env.TURNSTILE_SITE_KEY || '').trim() && (process.env.TURNSTILE_SECRET_KEY || '').trim()),
  });
});

module.exports = router;
