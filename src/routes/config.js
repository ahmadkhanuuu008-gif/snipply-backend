const router = require('express').Router();

// Public, non-sensitive frontend config (no auth needed)
router.get('/', (req, res) => {
  res.json({
    turnstile_site_key: process.env.TURNSTILE_SITE_KEY || null,
    turnstile_enabled: !!(process.env.TURNSTILE_SITE_KEY && process.env.TURNSTILE_SECRET_KEY),
  });
});

module.exports = router;
