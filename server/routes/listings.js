const express = require('express');
const fs = require('fs');
const path = require('path');
const db = require('../db');
const { requireAuth, requireSeller } = require('../middleware/auth');
const { upload, UPLOAD_DIR, resolveImagePaths } = require('../upload');

const router = express.Router();

const MAX_IMAGES = 4;
const EXTERNAL_PLATFORMS = ['ebay', 'mercari', 'whatnot'];

function isRemoteUrl(value) {
  return typeof value === 'string' && /^https?:\/\//i.test(value);
}

function imageUrlFromPath(p) {
  if (!p) return null;
  return isRemoteUrl(p) ? p : `/uploads/${p}`;
}

// `images` is this listing's rows from listing_images, already ordered by position.
function toPublicListing(row, images) {
  const imgs = (images || []).map((img) => ({ id: img.id, url: imageUrlFromPath(img.image_path) }));
  const primaryUrl = imgs.length > 0 ? imgs[0].url : imageUrlFromPath(row.image_path);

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
    image_url: primaryUrl,
    images: imgs,
    is_active: !!row.is_active,
    sold: row.quantity <= 0,
    external_platform: row.external_platform || null,
    external_listing_url: row.external_listing_url || null,
    created_at: row.created_at,
  };
}

async function fetchImagesForListingIds(listingIds) {
  const map = new Map();
  if (listingIds.length === 0) return map;
  const placeholders = listingIds.map(() => '?').join(',');
  const result = await db.execute({
    sql: `SELECT * FROM listing_images WHERE listing_id IN (${placeholders}) ORDER BY listing_id, position, id`,
    args: listingIds,
  });
  for (const row of result.rows) {
    if (!map.has(row.listing_id)) map.set(row.listing_id, []);
    map.get(row.listing_id).push(row);
  }
  return map;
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

// Available listings first (highest price to lowest), then sold-out ones (also highest to lowest).
const SOLD_EXPR = 'CASE WHEN listings.quantity <= 0 THEN 1 ELSE 0 END';
const FEED_ORDER_BY = `ORDER BY ${SOLD_EXPR} ASC, listings.price_cents DESC, listings.id DESC`;

function parseFeedCursor(raw) {
  if (!raw) return null;
  const parts = String(raw).split(':');
  if (parts.length !== 3) return null;
  const sold = parseInt(parts[0], 10);
  const price = parseInt(parts[1], 10);
  const id = parseInt(parts[2], 10);
  if (![sold, price, id].every(Number.isFinite)) return null;
  return { sold, price, id };
}

router.get('/', async (req, res) => {
  let limit = parseInt(req.query.limit, 10);
  if (!Number.isFinite(limit) || limit <= 0) limit = 12;
  limit = Math.min(limit, 50);

  const cursor = parseFeedCursor(req.query.cursor);

  let rows;
  if (cursor) {
    const result = await db.execute({
      sql: `${LISTING_SELECT}
            WHERE listings.is_active = 1 AND (
              ${SOLD_EXPR} > ?
              OR (${SOLD_EXPR} = ? AND listings.price_cents < ?)
              OR (${SOLD_EXPR} = ? AND listings.price_cents = ? AND listings.id < ?)
            )
            ${FEED_ORDER_BY} LIMIT ?`,
      args: [cursor.sold, cursor.sold, cursor.price, cursor.sold, cursor.price, cursor.id, limit + 1],
    });
    rows = result.rows;
  } else {
    const result = await db.execute({
      sql: `${LISTING_SELECT} WHERE listings.is_active = 1 ${FEED_ORDER_BY} LIMIT ?`,
      args: [limit + 1],
    });
    rows = result.rows;
  }

  rows = rows.slice();
  let nextCursor = null;
  if (rows.length > limit) {
    rows.pop(); // lookahead row only used to detect "is there a next page" — not shown, not used for the cursor
    const last = rows[rows.length - 1];
    nextCursor = `${last.quantity <= 0 ? 1 : 0}:${last.price_cents}:${last.id}`;
  }

  const imagesByListing = await fetchImagesForListingIds(rows.map((r) => r.id));
  res.json({ items: rows.map((row) => toPublicListing(row, imagesByListing.get(row.id))), nextCursor });
});

router.get('/:id', async (req, res) => {
  const id = Number(req.params.id);
  const result = await db.execute({ sql: `${LISTING_SELECT} WHERE listings.id = ?`, args: [id] });
  const row = result.rows[0];
  if (!row) return res.status(404).json({ error: 'Listing not found' });
  const imagesByListing = await fetchImagesForListingIds([id]);
  res.json({ listing: toPublicListing(row, imagesByListing.get(id)) });
});

// Seller-only: all of the current seller's own listings (active, inactive, sold — everything), for a management view.
router.get('/mine/all', requireAuth, requireSeller, async (req, res) => {
  const result = await db.execute({
    sql: `${LISTING_SELECT} WHERE listings.seller_id = ? ORDER BY listings.id DESC`,
    args: [req.user.id],
  });
  const imagesByListing = await fetchImagesForListingIds(result.rows.map((r) => r.id));
  res.json({ items: result.rows.map((row) => toPublicListing(row, imagesByListing.get(row.id))) });
});

router.post('/', requireAuth, requireSeller, (req, res, next) => {
  upload.array('images', MAX_IMAGES)(req, res, async (err) => {
    try {
      if (err) {
        const message = err.code === 'LIMIT_UNEXPECTED_FILE' ? `You can upload at most ${MAX_IMAGES} images` : err.message;
        return res.status(400).json({ error: message });
      }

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

      const imagePaths = await resolveImagePaths(req);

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
          imagePaths[0] || null,
          external.platform,
          external.url,
          new Date().toISOString(),
        ],
      });

      const listingId = Number(info.lastInsertRowid);
      const now = new Date().toISOString();
      for (let i = 0; i < imagePaths.length; i++) {
        await db.execute({
          sql: `INSERT INTO listing_images (listing_id, image_path, position, created_at) VALUES (?, ?, ?, ?)`,
          args: [listingId, imagePaths[i], i, now],
        });
      }

      const rowResult = await db.execute({ sql: `${LISTING_SELECT} WHERE listings.id = ?`, args: [listingId] });
      const imagesByListing = await fetchImagesForListingIds([listingId]);
      res.status(201).json({ listing: toPublicListing(rowResult.rows[0], imagesByListing.get(listingId)) });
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
  const imagesByListing = await fetchImagesForListingIds([id]);
  res.json({ listing: toPublicListing(rowResult.rows[0], imagesByListing.get(id)) });
});

// Add 1-N more images to an existing listing (up to MAX_IMAGES total across what it already has).
router.post('/:id/images', requireAuth, requireSeller, (req, res, next) => {
  upload.array('images', MAX_IMAGES)(req, res, async (err) => {
    try {
      if (err) {
        const message = err.code === 'LIMIT_UNEXPECTED_FILE' ? `You can upload at most ${MAX_IMAGES} images at once` : err.message;
        return res.status(400).json({ error: message });
      }

      const id = Number(req.params.id);
      const listingResult = await db.execute({ sql: 'SELECT * FROM listings WHERE id = ?', args: [id] });
      const listing = listingResult.rows[0];
      if (!listing) return res.status(404).json({ error: 'Listing not found' });
      if (listing.seller_id !== req.user.id) return res.status(403).json({ error: 'Not your listing' });

      const existingCountResult = await db.execute({
        sql: 'SELECT COUNT(*) AS c, COALESCE(MAX(position), -1) AS maxpos FROM listing_images WHERE listing_id = ?',
        args: [id],
      });
      const existingCount = Number(existingCountResult.rows[0].c);
      let nextPosition = Number(existingCountResult.rows[0].maxpos) + 1;

      const files = req.files || [];
      if (existingCount + files.length > MAX_IMAGES) {
        return res.status(400).json({ error: `This listing can have at most ${MAX_IMAGES} images (it already has ${existingCount})` });
      }

      const imagePaths = await resolveImagePaths(req);
      const now = new Date().toISOString();
      for (const imagePath of imagePaths) {
        await db.execute({
          sql: `INSERT INTO listing_images (listing_id, image_path, position, created_at) VALUES (?, ?, ?, ?)`,
          args: [id, imagePath, nextPosition, now],
        });
        nextPosition++;
      }

      const rowResult = await db.execute({ sql: `${LISTING_SELECT} WHERE listings.id = ?`, args: [id] });
      const imagesByListing = await fetchImagesForListingIds([id]);
      res.status(201).json({ listing: toPublicListing(rowResult.rows[0], imagesByListing.get(id)) });
    } catch (e) {
      next(e);
    }
  });
});

router.delete('/:id/images/:imageId', requireAuth, requireSeller, async (req, res) => {
  const id = Number(req.params.id);
  const imageId = Number(req.params.imageId);

  const listingResult = await db.execute({ sql: 'SELECT * FROM listings WHERE id = ?', args: [id] });
  const listing = listingResult.rows[0];
  if (!listing) return res.status(404).json({ error: 'Listing not found' });
  if (listing.seller_id !== req.user.id) return res.status(403).json({ error: 'Not your listing' });

  const imageResult = await db.execute({
    sql: 'SELECT * FROM listing_images WHERE id = ? AND listing_id = ?',
    args: [imageId, id],
  });
  const image = imageResult.rows[0];
  if (!image) return res.status(404).json({ error: 'Image not found on this listing' });

  await db.execute({ sql: 'DELETE FROM listing_images WHERE id = ?', args: [imageId] });

  if (image.image_path && !isRemoteUrl(image.image_path)) {
    fs.unlink(path.join(UPLOAD_DIR, image.image_path), () => {});
  }

  const rowResult = await db.execute({ sql: `${LISTING_SELECT} WHERE listings.id = ?`, args: [id] });
  const imagesByListing = await fetchImagesForListingIds([id]);
  res.json({ listing: toPublicListing(rowResult.rows[0], imagesByListing.get(id)) });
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

  const imagesResult = await db.execute({ sql: 'SELECT image_path FROM listing_images WHERE listing_id = ?', args: [id] });

  await db.execute({ sql: 'DELETE FROM listings WHERE id = ?', args: [id] }); // cascades to listing_images

  for (const img of imagesResult.rows) {
    if (img.image_path && !isRemoteUrl(img.image_path)) {
      fs.unlink(path.join(UPLOAD_DIR, img.image_path), () => {});
    }
  }
  if (listing.image_path && !isRemoteUrl(listing.image_path)) {
    fs.unlink(path.join(UPLOAD_DIR, listing.image_path), () => {});
  }

  res.json({ ok: true });
});

module.exports = router;
