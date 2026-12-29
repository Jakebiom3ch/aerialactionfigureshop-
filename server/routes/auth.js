const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    is_seller: !!user.is_seller,
  };
}

router.post('/signup', async (req, res) => {
  const { username, email, password } = req.body || {};

  if (typeof username !== 'string' || username.trim().length < 3) {
    return res.status(400).json({ error: 'Username must be at least 3 characters' });
  }
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'A valid email is required' });
  }
  if (typeof password !== 'string' || password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters' });
  }

  const cleanUsername = username.trim();
  const cleanEmail = email.trim().toLowerCase();

  const existingResult = await db.execute({
    sql: 'SELECT id FROM users WHERE username = ? OR email = ?',
    args: [cleanUsername, cleanEmail],
  });
  if (existingResult.rows[0]) {
    return res.status(400).json({ error: 'Username or email already in use' });
  }

  const hash = bcrypt.hashSync(password, 10);
  const info = await db.execute({
    sql: `INSERT INTO users (username, email, password_hash, is_seller, created_at) VALUES (?, ?, ?, 0, ?)`,
    args: [cleanUsername, cleanEmail, hash, new Date().toISOString()],
  });

  const userResult = await db.execute({
    sql: 'SELECT id, username, email, is_seller FROM users WHERE id = ?',
    args: [info.lastInsertRowid],
  });
  const user = userResult.rows[0];

  req.session.userId = user.id;
  res.json({ user: publicUser(user) });
});

router.post('/login', async (req, res) => {
  const { usernameOrEmail, password } = req.body || {};
  if (typeof usernameOrEmail !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'Username/email and password are required' });
  }

  const clean = usernameOrEmail.trim().toLowerCase();
  const userResult = await db.execute({
    sql: 'SELECT * FROM users WHERE lower(username) = ? OR lower(email) = ?',
    args: [clean, clean],
  });
  const user = userResult.rows[0];

  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  req.session.userId = user.id;
  res.json({ user: publicUser(user) });
});

router.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('connect.sid');
    res.json({ ok: true });
  });
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

router.patch('/me', requireAuth, async (req, res) => {
  const { current_password, new_password, email } = req.body || {};

  const fullUserResult = await db.execute({
    sql: 'SELECT * FROM users WHERE id = ?',
    args: [req.user.id],
  });
  const fullUser = fullUserResult.rows[0];
  if (typeof current_password !== 'string' || !bcrypt.compareSync(current_password, fullUser.password_hash)) {
    return res.status(401).json({ error: 'Current password is incorrect' });
  }

  const updates = {};

  if (email !== undefined) {
    const cleanEmail = String(email).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ error: 'A valid email is required' });
    }
    const existingResult = await db.execute({
      sql: 'SELECT id FROM users WHERE email = ? AND id != ?',
      args: [cleanEmail, req.user.id],
    });
    if (existingResult.rows[0]) {
      return res.status(400).json({ error: 'Email already in use' });
    }
    updates.email = cleanEmail;
  }

  if (new_password !== undefined) {
    if (typeof new_password !== 'string' || new_password.length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters' });
    }
    updates.password_hash = bcrypt.hashSync(new_password, 10);
  }

  const keys = Object.keys(updates);
  if (keys.length === 0) {
    return res.status(400).json({ error: 'Nothing to update' });
  }

  const setClause = keys.map((k) => `${k} = ?`).join(', ');
  const values = keys.map((k) => updates[k]);
  await db.execute({
    sql: `UPDATE users SET ${setClause} WHERE id = ?`,
    args: [...values, req.user.id],
  });

  const userResult = await db.execute({
    sql: 'SELECT * FROM users WHERE id = ?',
    args: [req.user.id],
  });
  res.json({ user: publicUser(userResult.rows[0]) });
});

module.exports = router;
