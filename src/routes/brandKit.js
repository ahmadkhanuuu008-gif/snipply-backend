// Brand kit endpoints: GET current kit, PUT (replace) it.
const router = require('express').Router();
const auth = require('../middleware/auth');
const { getBrandKit, saveBrandKitFor } = require('../services/brandKit');

router.get('/', auth, async (req, res) => {
  try {
    const kit = await getBrandKit(req.user.id);
    res.json({ brandKit: kit });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.put('/', auth, async (req, res) => {
  try {
    const settings = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? (req.body.brandKit && typeof req.body.brandKit === 'object' ? req.body.brandKit : req.body)
      : null;
    if (!settings) return res.status(400).json({ error: 'Brand kit object required' });
    const kit = await saveBrandKitFor(req.user.id, settings);
    res.json({ brandKit: kit });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
