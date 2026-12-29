const express = require('express');
const db = require('../db');
const { requireAuth, requireSeller } = require('../middleware/auth');

const router = express.Router();

router.post('/listings/:id/purchase', requireAuth, async (req, res) => {
  const listingId = Number(req.params.id);
  const { quantity, address_id, payment_method_id } = req.body || {};

  const qty = Number(quantity);
  if (!Number.isFinite(qty) || qty <= 0 || !Number.isInteger(qty)) {
    return res.status(400).json({ error: 'quantity must be a positive integer' });
  }

  const addressId = Number(address_id);
  if (!Number.isFinite(addressId)) {
    return res.status(400).json({ error: 'address_id is required' });
  }

  const paymentMethodId = Number(payment_method_id);
  if (!Number.isFinite(paymentMethodId)) {
    return res.status(400).json({ error: 'payment_method_id is required' });
  }

  const addressResult = await db.execute({ sql: 'SELECT * FROM addresses WHERE id = ?', args: [addressId] });
  const address = addressResult.rows[0];
  if (!address || address.user_id !== req.user.id) {
    return res.status(400).json({ error: 'Invalid address' });
  }

  const paymentMethodResult = await db.execute({
    sql: 'SELECT * FROM payment_methods WHERE id = ?',
    args: [paymentMethodId],
  });
  const paymentMethod = paymentMethodResult.rows[0];
  if (!paymentMethod || paymentMethod.user_id !== req.user.id) {
    return res.status(400).json({ error: 'Invalid payment method' });
  }

  let result;
  let txError = null;

  const tx = await db.transaction('write');
  try {
    const listingResult = await tx.execute({ sql: 'SELECT * FROM listings WHERE id = ?', args: [listingId] });
    const listing = listingResult.rows[0];
    if (!listing || !listing.is_active) {
      txError = { status: 404, message: 'Listing not found' };
    } else if (listing.quantity < qty) {
      txError = { status: 400, message: `Only ${listing.quantity} remaining in stock` };
    } else {
      await tx.execute({
        sql: 'UPDATE listings SET quantity = quantity - ? WHERE id = ?',
        args: [qty, listingId],
      });

      const addressSnapshot = JSON.stringify({
        full_name: address.full_name,
        line1: address.line1,
        line2: address.line2,
        city: address.city,
        state: address.state,
        zip: address.zip,
        country: address.country,
        phone: address.phone,
      });

      const totalCents = listing.price_cents * qty;

      const info = await tx.execute({
        sql: `INSERT INTO orders (listing_id, buyer_id, quantity, total_cents, status, shipping_address_json, buyer_payment_type, buyer_payment_handle, created_at)
              VALUES (?, ?, ?, ?, 'awaiting_payment', ?, ?, ?, ?)`,
        args: [
          listingId,
          req.user.id,
          qty,
          totalCents,
          addressSnapshot,
          paymentMethod.type,
          paymentMethod.handle,
          new Date().toISOString(),
        ],
      });

      const orderResult = await tx.execute({ sql: 'SELECT * FROM orders WHERE id = ?', args: [info.lastInsertRowid] });
      result = orderResult.rows[0];
    }

    if (txError) {
      await tx.rollback();
    } else {
      await tx.commit();
    }
  } catch (e) {
    await tx.rollback();
    throw e;
  } finally {
    tx.close();
  }

  if (txError) {
    return res.status(txError.status).json({ error: txError.message });
  }

  const settingsResult = await db.execute(
    'SELECT seller_cashapp_tag, seller_paypal_link, seller_zelle_handle FROM settings WHERE id = 1'
  );
  const settings = settingsResult.rows[0];

  res.status(201).json({
    order: {
      ...result,
      shipping_address: JSON.parse(result.shipping_address_json),
    },
    seller_cashapp_tag: settings ? settings.seller_cashapp_tag : '',
    seller_paypal_link: settings ? settings.seller_paypal_link : '',
    seller_zelle_handle: settings ? settings.seller_zelle_handle : '',
  });
});

router.get('/orders/mine', requireAuth, async (req, res) => {
  const result = await db.execute({
    sql: `SELECT orders.*, listings.title AS listing_title, listings.image_path AS listing_image_path, listings.price_cents AS listing_price_cents
          FROM orders
          JOIN listings ON listings.id = orders.listing_id
          WHERE orders.buyer_id = ?
          ORDER BY orders.id DESC`,
    args: [req.user.id],
  });

  const orders = result.rows.map((row) => ({
    ...row,
    shipping_address: row.shipping_address_json ? JSON.parse(row.shipping_address_json) : null,
    listing_image_url: row.listing_image_path
      ? (/^https?:\/\//i.test(row.listing_image_path) ? row.listing_image_path : `/uploads/${row.listing_image_path}`)
      : null,
  }));

  res.json({ orders });
});

router.get('/orders', requireAuth, requireSeller, async (req, res) => {
  const result = await db.execute(
    `SELECT orders.*, listings.title AS listing_title, users.username AS buyer_username
     FROM orders
     JOIN listings ON listings.id = orders.listing_id
     JOIN users ON users.id = orders.buyer_id
     ORDER BY orders.id DESC`
  );

  const orders = result.rows.map((row) => ({
    ...row,
    shipping_address: row.shipping_address_json ? JSON.parse(row.shipping_address_json) : null,
  }));

  res.json({ orders });
});

router.patch('/orders/:id', requireAuth, requireSeller, async (req, res) => {
  const id = Number(req.params.id);
  const { status } = req.body || {};
  const validStatuses = ['awaiting_payment', 'paid', 'shipped', 'cancelled'];

  if (!validStatuses.includes(status)) {
    return res.status(400).json({ error: 'Invalid status' });
  }

  const orderResult = await db.execute({ sql: 'SELECT * FROM orders WHERE id = ?', args: [id] });
  const order = orderResult.rows[0];
  if (!order) return res.status(404).json({ error: 'Order not found' });

  const tx = await db.transaction('write');
  try {
    if (status === 'cancelled' && order.status !== 'cancelled') {
      await tx.execute({
        sql: 'UPDATE listings SET quantity = quantity + ? WHERE id = ?',
        args: [order.quantity, order.listing_id],
      });
    }
    await tx.execute({ sql: 'UPDATE orders SET status = ? WHERE id = ?', args: [status, id] });
    await tx.commit();
  } catch (e) {
    await tx.rollback();
    throw e;
  } finally {
    tx.close();
  }

  const updatedResult = await db.execute({ sql: 'SELECT * FROM orders WHERE id = ?', args: [id] });
  res.json({ order: updatedResult.rows[0] });
});

module.exports = router;
