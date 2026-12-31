const router = require('express').Router();
const auth = require('../middleware/auth');
const { claimReferral, referralStats } = require('../services/referral');

// GET /api/referral/me — invite link + friends joined + credits earned
router.get('/me', auth, async (req, res) => {
  try { res.json(await referralStats(req.user.id)); }
  catch (err) { console.error('[referral]', err.message); res.status(500).json({ error: 'Referral info unavailable' }); }
});

// POST /api/referral/claim {ref} — new user signed up via invite link and
// started using Snipply: inviter gets +1000 credits (once per new user).
router.post('/claim', auth, async (req, res) => {
  try {
    const result = await claimReferral(req.user, req.body?.ref);
    res.json(result);
  } catch (err) {
    console.error('[referral claim]', err.message);
    res.status(500).json({ error: 'Referral claim failed — try again shortly' });
  }
});

module.exports = router;
