const express = require('express');
const db = require('../db');
const { requireAuth, requireSeller } = require('../middleware/auth');
const { upload, resolveImagePath } = require('../upload');

const router = express.Router();

function isRemoteUrl(value) {
  return typeof value === 'string' && /^https?:\/\//i.test(value);
}

function publicSettings(row) {
  return {
    store_name: row.store_name,
    whatnot_url: row.whatnot_url,
    instagram_url: row.instagram_url,
    other_url: row.other_url,
    seller_cashapp_tag: row.seller_cashapp_tag,
    seller_paypal_link: row.seller_paypal_link,
    seller_zelle_handle: row.seller_zelle_handle,
    hero_image_path: row.hero_image_path,
    hero_image_url: row.hero_image_path
      ? (isRemoteUrl(row.hero_image_path) ? row.hero_image_path : `/uploads/${row.hero_image_path}`)
      : null,
  };
}

router.get('/', async (req, res) => {
  const result = await db.execute('SELECT * FROM settings WHERE id = 1');
  res.json({ settings: publicSettings(result.rows[0]) });
});

const EDITABLE_FIELDS = [
  'store_name',
  'whatnot_url',
  'instagram_url',
  'other_url',
  'seller_cashapp_tag',
  'seller_paypal_link',
  'seller_zelle_handle',
];

router.patch('/', requireAuth, requireSeller, async (req, res) => {
  const updates = {};
  for (const field of EDITABLE_FIELDS) {
    if (req.body && req.body[field] !== undefined) {
      updates[field] = String(req.body[field]).trim();
    }
  }

  const keys = Object.keys(updates);
  if (keys.length === 0) {
    return res.status(400).json({ error: 'No valid fields to update' });
  }

  if (updates.store_name !== undefined && !updates.store_name) {
    return res.status(400).json({ error: 'store_name cannot be empty' });
  }

  const setClause = keys.map((k) => `${k} = ?`).join(', ');
  const values = keys.map((k) => updates[k]);
  await db.execute({
    sql: `UPDATE settings SET ${setClause}, updated_at = ? WHERE id = 1`,
    args: [...values, new Date().toISOString()],
  });

  const result = await db.execute('SELECT * FROM settings WHERE id = 1');
  res.json({ settings: publicSettings(result.rows[0]) });
});

router.post('/hero-image', requireAuth, requireSeller, (req, res, next) => {
  upload.single('image')(req, res, async (err) => {
    try {
      if (err) return res.status(400).json({ error: err.message });
      if (!req.file) return res.status(400).json({ error: 'image file is required' });

      const imagePath = await resolveImagePath(req);

      await db.execute({
        sql: 'UPDATE settings SET hero_image_path = ?, updated_at = ? WHERE id = 1',
        args: [imagePath, new Date().toISOString()],
      });

      const result = await db.execute('SELECT * FROM settings WHERE id = 1');
      res.json({ settings: publicSettings(result.rows[0]) });
    } catch (e) {
      next(e);
    }
  });
});

module.exports = router;
