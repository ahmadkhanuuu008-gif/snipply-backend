const router = require('express').Router();
const auth = require('../middleware/auth');
const { getUsage, isGuestUser } = require('../services/usage');

// GET /api/stats — clip allowance for the signed-in user (guest or not)
router.get('/', auth, async (req, res) => {
  try {
    const usage = await getUsage({
      userId: req.user.id,
      isGuest: isGuestUser(req.user),
    });
    res.json(usage);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
