const express = require('express');
const fs = require('fs');
const path = require('path');
const db = require('../db');
const { requireAuth, requireSeller } = require('../middleware/auth');
const { upload, UPLOAD_DIR, resolveImagePath } = require('../upload');

const router = express.Router();

const EXTERNAL_PLATFORMS = ['ebay', 'mercari', 'whatnot'];

function isRemoteUrl(value) {
  return typeof value === 'string' && /^https?:\/\//i.test(value);
}

function toPublicListing(row) {
  return {
    id: row.id,
    seller_id: row.seller_id,
    seller_username: row.seller_username,
    title: row.title,
    wrestler_name: row.wrestler_name,
    description: row.description,
    price_cents: row.price_cents,
    quantity: row.quantity,
    image_path: row.image_path,
    image_url: row.image_path ? (isRemoteUrl(row.image_path) ? row.image_path : `/uploads/${row.image_path}`) : null,
    is_active: !!row.is_active,
    sold: row.quantity <= 0,
    external_platform: row.external_platform || null,
    external_listing_url: row.external_listing_url || null,
    created_at: row.created_at,
  };
}

function parseExternalListing(body) {
  const platformRaw = body.external_platform;
  const urlRaw = body.external_listing_url;

  const platform = platformRaw && String(platformRaw).trim() ? String(platformRaw).trim().toLowerCase() : null;
  const url = urlRaw && String(urlRaw).trim() ? String(urlRaw).trim() : null;

  if (platform && !EXTERNAL_PLATFORMS.includes(platform)) {
    return { error: `external_platform must be one of: ${EXTERNAL_PLATFORMS.join(', ')}` };
  }
  if (platform && !url) {
    return { error: 'external_listing_url is required when external_platform is set' };
  }
  if (url && !platform) {
    return { error: 'external_platform is required when external_listing_url is set' };
  }
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('bad protocol');
    } catch (e) {
      return { error: 'external_listing_url must be a valid http(s) URL' };
    }
  }

  return { platform, url };
}

const LISTING_SELECT = `
  SELECT listings.*, users.username AS seller_username
  FROM listings
  JOIN users ON users.id = listings.seller_id
`;

router.get('/', async (req, res) => {
  let limit = parseInt(req.query.limit, 10);
  if (!Number.isFinite(limit) || limit <= 0) limit = 12;
  limit = Math.min(limit, 50);

  const cursor = req.query.cursor ? parseInt(req.query.cursor, 10) : null;

  let rows;
  if (cursor && Number.isFinite(cursor)) {
    const result = await db.execute({
      sql: `${LISTING_SELECT} WHERE listings.id < ? AND listings.is_active = 1 ORDER BY listings.id DESC LIMIT ?`,
      args: [cursor, limit + 1],
    });
    rows = result.rows;
  } else {
    const result = await db.execute({
      sql: `${LISTING_SELECT} WHERE listings.is_active = 1 ORDER BY listings.id DESC LIMIT ?`,
      args: [limit + 1],
    });
    rows = result.rows;
  }

  rows = rows.slice();
  let nextCursor = null;
  if (rows.length > limit) {
    const extra = rows.pop();
    nextCursor = extra.id;
  }

  res.json({ items: rows.map(toPublicListing), nextCursor });
});

router.get('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const result = await db.execute({ sql: `${LISTING_SELECT} WHERE listings.id = ?`, args: [id] });
  const row = result.rows[0];
  if (!row) return res.status(404).json({ error: 'Listing not found' });
  res.json({ listing: toPublicListing(row) });
});

router.post('/', requireAuth, requireSeller, (req, res, next) => {
  upload.single('image')(req, res, async (err) => {
    try {
      if (err) return res.status(400).json({ error: err.message });

      const { title, wrestler_name, description, price_cents, quantity } = req.body || {};

      if (typeof title !== 'string' || !title.trim()) {
        return res.status(400).json({ error: 'title is required' });
      }
      if (typeof wrestler_name !== 'string' || !wrestler_name.trim()) {
        return res.status(400).json({ error: 'wrestler_name is required' });
      }
      const priceCents = Number(price_cents);
      if (!Number.isFinite(priceCents) || priceCents <= 0 || !Number.isInteger(priceCents)) {
        return res.status(400).json({ error: 'price_cents must be a positive integer' });
      }
      const qty = Number(quantity);
      if (!Number.isFinite(qty) || qty < 0 || !Number.isInteger(qty)) {
        return res.status(400).json({ error: 'quantity must be a non-negative integer' });
      }

      const external = parseExternalListing(req.body || {});
      if (external.error) return res.status(400).json({ error: external.error });

      const imagePath = await resolveImagePath(req);

      const info = await db.execute({
        sql: `INSERT INTO listings (seller_id, title, wrestler_name, description, price_cents, quantity, image_path, is_active, external_platform, external_listing_url, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        args: [
          req.user.id,
          title.trim(),
          wrestler_name.trim(),
          (description || '').trim(),
          priceCents,
          qty,
          imagePath,
          external.platform,
          external.url,
          new Date().toISOString(),
        ],
      });

      const rowResult = await db.execute({
        sql: `${LISTING_SELECT} WHERE listings.id = ?`,
        args: [info.lastInsertRowid],
      });
      res.status(201).json({ listing: toPublicListing(rowResult.rows[0]) });
    } catch (e) {
      next(e);
    }
  });
});

router.patch('/:id', requireAuth, requireSeller, async (req, res) => {
  const id = Number(req.params.id);
  const listingResult = await db.execute({ sql: 'SELECT * FROM listings WHERE id = ?', args: [id] });
  const listing = listingResult.rows[0];
  if (!listing) return res.status(404).json({ error: 'Listing not found' });
  if (listing.seller_id !== req.user.id) return res.status(403).json({ error: 'Not your listing' });

  const updates = {};
  const { price_cents, quantity, description, is_active, title, wrestler_name } = req.body || {};

  if (price_cents !== undefined) {
    const priceCents = Number(price_cents);
    if (!Number.isFinite(priceCents) || priceCents <= 0 || !Number.isInteger(priceCents)) {
      return res.status(400).json({ error: 'price_cents must be a positive integer' });
    }
    updates.price_cents = priceCents;
  }
  if (quantity !== undefined) {
    const qty = Number(quantity);
    if (!Number.isFinite(qty) || qty < 0 || !Number.isInteger(qty)) {
      return res.status(400).json({ error: 'quantity must be a non-negative integer' });
    }
    updates.quantity = qty;
  }
  if (description !== undefined) {
    updates.description = String(description).trim();
  }
  if (title !== undefined) {
    if (!String(title).trim()) return res.status(400).json({ error: 'title cannot be empty' });
    updates.title = String(title).trim();
  }
  if (wrestler_name !== undefined) {
    if (!String(wrestler_name).trim()) return res.status(400).json({ error: 'wrestler_name cannot be empty' });
    updates.wrestler_name = String(wrestler_name).trim();
  }
  if (is_active !== undefined) {
    updates.is_active = is_active ? 1 : 0;
  }
  if (req.body && (req.body.external_platform !== undefined || req.body.external_listing_url !== undefined)) {
    const external = parseExternalListing(req.body);
    if (external.error) return res.status(400).json({ error: external.error });
    updates.external_platform = external.platform;
    updates.external_listing_url = external.url;
  }

  const keys = Object.keys(updates);
  if (keys.length === 0) {
    return res.status(400).json({ error: 'No valid fields to update' });
  }

  const setClause = keys.map((k) => `${k} = ?`).join(', ');
  const values = keys.map((k) => updates[k]);
  await db.execute({ sql: `UPDATE listings SET ${setClause} WHERE id = ?`, args: [...values, id] });

  const rowResult = await db.execute({ sql: `${LISTING_SELECT} WHERE listings.id = ?`, args: [id] });
  res.json({ listing: toPublicListing(rowResult.rows[0]) });
});

router.delete('/:id', requireAuth, requireSeller, async (req, res) => {
  const id = Number(req.params.id);
  const listingResult = await db.execute({ sql: 'SELECT * FROM listings WHERE id = ?', args: [id] });
  const listing = listingResult.rows[0];
  if (!listing) return res.status(404).json({ error: 'Listing not found' });
  if (listing.seller_id !== req.user.id) return res.status(403).json({ error: 'Not your listing' });

  const orderCountResult = await db.execute({
    sql: 'SELECT COUNT(*) AS c FROM orders WHERE listing_id = ?',
    args: [id],
  });
  if (orderCountResult.rows[0].c > 0) {
    return res.status(400).json({
      error: 'This listing has order history and cannot be deleted. Set it inactive instead (quantity 0 or is_active=false) to hide it from the feed.',
    });
  }

  await db.execute({ sql: 'DELETE FROM listings WHERE id = ?', args: [id] });

  if (listing.image_path && !isRemoteUrl(listing.image_path)) {
    const filePath = path.join(UPLOAD_DIR, listing.image_path);
    fs.unlink(filePath, () => {});
  }

  res.json({ ok: true });
});

module.exports = router;
