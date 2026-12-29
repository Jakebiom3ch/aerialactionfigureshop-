const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.get('/', requireAuth, async (req, res) => {
  const result = await db.execute({
    sql: 'SELECT * FROM payment_methods WHERE user_id = ? ORDER BY is_default DESC, id DESC',
    args: [req.user.id],
  });
  res.json({ payment_methods: result.rows });
});

router.post('/', requireAuth, async (req, res) => {
  const { type, handle, is_default } = req.body || {};

  if (!['cashapp', 'paypal', 'zelle'].includes(type)) {
    return res.status(400).json({ error: "type must be 'cashapp', 'paypal', or 'zelle'" });
  }
  if (typeof handle !== 'string' || !handle.trim()) {
    return res.status(400).json({ error: 'handle is required' });
  }

  const statements = [];
  if (is_default) {
    statements.push({
      sql: 'UPDATE payment_methods SET is_default = 0 WHERE user_id = ?',
      args: [req.user.id],
    });
  }
  statements.push({
    sql: `INSERT INTO payment_methods (user_id, type, handle, is_default, created_at) VALUES (?, ?, ?, ?, ?)`,
    args: [req.user.id, type, handle.trim(), is_default ? 1 : 0, new Date().toISOString()],
  });

  const results = await db.batch(statements, 'write');
  const insertResult = results[results.length - 1];
  const id = insertResult.lastInsertRowid;

  const rowResult = await db.execute({ sql: 'SELECT * FROM payment_methods WHERE id = ?', args: [id] });
  res.status(201).json({ payment_method: rowResult.rows[0] });
});

router.delete('/:id', requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  const rowResult = await db.execute({ sql: 'SELECT * FROM payment_methods WHERE id = ?', args: [id] });
  const row = rowResult.rows[0];
  if (!row || row.user_id !== req.user.id) {
    return res.status(404).json({ error: 'Payment method not found' });
  }
  await db.execute({ sql: 'DELETE FROM payment_methods WHERE id = ?', args: [id] });
  res.json({ ok: true });
});

module.exports = router;
