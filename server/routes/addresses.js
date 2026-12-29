const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.get('/', requireAuth, async (req, res) => {
  const result = await db.execute({
    sql: 'SELECT * FROM addresses WHERE user_id = ? ORDER BY is_default DESC, id DESC',
    args: [req.user.id],
  });
  res.json({ addresses: result.rows });
});

router.post('/', requireAuth, async (req, res) => {
  const { full_name, line1, line2, city, state, zip, country, phone, is_default } = req.body || {};

  const required = { full_name, line1, city, state, zip, country };
  for (const [key, val] of Object.entries(required)) {
    if (typeof val !== 'string' || !val.trim()) {
      return res.status(400).json({ error: `${key} is required` });
    }
  }

  const statements = [];
  if (is_default) {
    statements.push({
      sql: 'UPDATE addresses SET is_default = 0 WHERE user_id = ?',
      args: [req.user.id],
    });
  }
  statements.push({
    sql: `INSERT INTO addresses (user_id, full_name, line1, line2, city, state, zip, country, phone, is_default, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      req.user.id,
      full_name.trim(),
      line1.trim(),
      (line2 || '').trim(),
      city.trim(),
      state.trim(),
      zip.trim(),
      country.trim(),
      (phone || '').trim(),
      is_default ? 1 : 0,
      new Date().toISOString(),
    ],
  });

  const results = await db.batch(statements, 'write');
  const insertResult = results[results.length - 1];
  const id = insertResult.lastInsertRowid;

  const rowResult = await db.execute({ sql: 'SELECT * FROM addresses WHERE id = ?', args: [id] });
  res.status(201).json({ address: rowResult.rows[0] });
});

router.delete('/:id', requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  const rowResult = await db.execute({ sql: 'SELECT * FROM addresses WHERE id = ?', args: [id] });
  const row = rowResult.rows[0];
  if (!row || row.user_id !== req.user.id) {
    return res.status(404).json({ error: 'Address not found' });
  }
  await db.execute({ sql: 'DELETE FROM addresses WHERE id = ?', args: [id] });
  res.json({ ok: true });
});

module.exports = router;
