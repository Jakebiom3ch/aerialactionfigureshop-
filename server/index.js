const path = require('path');
const express = require('express');
const session = require('express-session');
require('express-async-errors');

// Initializes/seeds the DB as a side effect of requiring it.
const db = require('./db');

const authRoutes = require('./routes/auth');
const addressRoutes = require('./routes/addresses');
const paymentMethodRoutes = require('./routes/paymentMethods');
const listingRoutes = require('./routes/listings');
const orderRoutes = require('./routes/orders');
const settingsRoutes = require('./routes/settings');

const app = express();
const PORT = process.env.PORT || 3000;
const isDev = process.env.NODE_ENV !== 'production';

if (!isDev && !process.env.SESSION_SECRET) {
  console.error('FATAL: SESSION_SECRET environment variable must be set in production.');
  process.exit(1);
}

if (!isDev) {
  // Render (and most PaaS providers) terminate TLS at a proxy in front of the app;
  // trusting the proxy lets Express see the connection as secure so the session
  // cookie's `secure` flag behaves correctly.
  app.set('trust proxy', 1);
}

if (isDev) {
  // Auto-refreshes the browser when files in public/ or uploads/ change.
  const livereload = require('livereload');
  const connectLivereload = require('connect-livereload');
  const liveReloadServer = livereload.createServer({ exts: ['html', 'css', 'js'] });
  liveReloadServer.watch([
    path.join(__dirname, '..', 'public'),
    path.join(__dirname, '..', 'uploads'),
  ]);
  app.use(connectLivereload());
}

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use(session({
  name: 'connect.sid',
  secret: isDev ? (process.env.SESSION_SECRET || 'aerial-action-figure-shop-dev-secret-change-me') : process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: isDev ? false : true, // local dev over http; secure cookies in production over HTTPS
    maxAge: 1000 * 60 * 60 * 24 * 7, // 1 week
  },
}));

app.use('/uploads', express.static(path.join(__dirname, '..', 'uploads')));
app.use(express.static(path.join(__dirname, '..', 'public')));

app.use('/api/auth', authRoutes);
app.use('/api/addresses', addressRoutes);
app.use('/api/payment-methods', paymentMethodRoutes);
app.use('/api/listings', listingRoutes);
app.use('/api', orderRoutes); // defines /api/listings/:id/purchase, /api/orders, /api/orders/mine, /api/orders/:id
app.use('/api/settings', settingsRoutes);

// Fallback 404 for unmatched API routes
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Basic error handler (e.g. multer errors thrown outside explicit handling)
app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Internal server error' });
});

db.ready
  .then(() => {
    app.listen(PORT, () => {
      console.log(`AerialActionFigureShop server running at http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error('FATAL: database migration/seed failed:', err);
    process.exit(1);
  });
