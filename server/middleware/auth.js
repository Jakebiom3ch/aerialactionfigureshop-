const db = require('../db');

async function requireAuth(req, res, next) {
  if (!req.session || !req.session.userId) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  const result = await db.execute({
    sql: 'SELECT id, username, email, is_seller FROM users WHERE id = ?',
    args: [req.session.userId],
  });
  const user = result.rows[0];
  if (!user) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  req.user = user;
  next();
}

function requireSeller(req, res, next) {
  if (!req.user || !req.user.is_seller) {
    return res.status(403).json({ error: 'Seller account required' });
  }
  next();
}

module.exports = { requireAuth, requireSeller };
