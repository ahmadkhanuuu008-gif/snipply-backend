// Direct binary asset uploads: signature logo, music, end card.
// Bytes are validated server-side (magic bytes + size cap + type allowlist)
// BEFORE anything reaches storage — declared content-type is never trusted.
const router = require('express').Router();
const express = require('express');
const auth = require('../middleware/auth');
const { v4: uuidv4 } = require('uuid');
const { validateAsset, KINDS } = require('../services/uploadValidation');
const { uploadFile, getSignedUrl } = require('../services/storage');

// Raw body up to the largest allowed asset (endcard video 100MB + slack)
router.post('/', auth, express.raw({ type: '*/*', limit: '110mb' }), async (req, res) => {
  try {
    const kind = String(req.headers['x-asset-kind'] || '').toLowerCase();
    const filename = decodeURIComponent(String(req.headers['x-filename'] || ''));
    const contentType = String(req.headers['content-type'] || '');

    if (!KINDS[kind] || kind === 'video') {
      return res.status(400).json({
        error: `asset kind must be one of: ${Object.keys(KINDS).filter((k) => k !== 'video').join(', ')}`,
      });
    }

    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const check = validateAsset(kind, body, { filename, contentType });
    if (!check.ok) return res.status(400).json({ error: check.error });

    const safeName = (filename || 'asset').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
    const fileKey = `assets/${req.user.id}/${uuidv4()}-${safeName.split('.').slice(0, -1).join('.') || 'asset'}.${check.ext}`;
    await uploadFile(fileKey, body, check.contentType);
    const url = await getSignedUrl(fileKey, 7 * 24 * 3600);

    res.json({
      fileKey,
      url,
      kind,
      contentType: check.contentType,
      name: filename || safeName,
      size: body.length,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
