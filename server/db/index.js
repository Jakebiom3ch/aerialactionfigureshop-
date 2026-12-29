const path = require('path');
const fs = require('fs');
const { createClient } = require('@libsql/client');
const bcrypt = require('bcryptjs');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, 'store.sqlite');

const clientConfig = {
  url: process.env.TURSO_DATABASE_URL || 'file:' + DB_PATH,
};
if (process.env.TURSO_AUTH_TOKEN) {
  clientConfig.authToken = process.env.TURSO_AUTH_TOKEN;
}

const db = createClient(clientConfig);

async function applyPragmas() {
  // These PRAGMAs mirror the settings the previous better-sqlite3 setup used.
  // They apply to local file: databases; a hosted Turso DB manages its own
  // journaling and may ignore/no-op journal_mode, but foreign_keys is honored
  // per-connection there too.
  try {
    await db.execute('PRAGMA journal_mode = WAL');
  } catch (e) {
    // Not fatal — e.g. some remote modes don't support changing journal_mode.
  }
  await db.execute('PRAGMA foreign_keys = ON');
}

async function columnExists(table, column) {
  const result = await db.execute(`PRAGMA table_info(${table})`);
  return result.rows.some((c) => c.name === column);
}

async function migrate() {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      is_seller INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS addresses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      full_name TEXT NOT NULL,
      line1 TEXT NOT NULL,
      line2 TEXT,
      city TEXT NOT NULL,
      state TEXT NOT NULL,
      zip TEXT NOT NULL,
      country TEXT NOT NULL,
      phone TEXT,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS payment_methods (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK(type IN ('cashapp','paypal')),
      handle TEXT NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS listings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      seller_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      wrestler_name TEXT NOT NULL,
      description TEXT,
      price_cents INTEGER NOT NULL,
      quantity INTEGER NOT NULL,
      image_path TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      listing_id INTEGER NOT NULL REFERENCES listings(id),
      buyer_id INTEGER NOT NULL REFERENCES users(id),
      quantity INTEGER NOT NULL,
      total_cents INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('awaiting_payment','paid','shipped','cancelled')) DEFAULT 'awaiting_payment',
      shipping_address_json TEXT,
      buyer_payment_type TEXT,
      buyer_payment_handle TEXT,
      created_at TEXT NOT NULL
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      store_name TEXT NOT NULL DEFAULT 'AerialActionFigureShop',
      whatnot_url TEXT NOT NULL DEFAULT '',
      instagram_url TEXT NOT NULL DEFAULT '',
      other_url TEXT NOT NULL DEFAULT '',
      seller_cashapp_tag TEXT NOT NULL DEFAULT '',
      seller_paypal_link TEXT NOT NULL DEFAULT '',
      hero_image_path TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    )
  `);

  // Widen payment_methods.type to include 'zelle'. SQLite can't ALTER a CHECK
  // constraint in place, so rebuild the table when the old constraint is found.
  const pmSchemaResult = await db.execute(
    `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'payment_methods'`
  );
  const pmSchema = pmSchemaResult.rows[0];
  if (pmSchema && !pmSchema.sql.includes("'zelle'")) {
    await db.batch(
      [
        `CREATE TABLE payment_methods_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          type TEXT NOT NULL CHECK(type IN ('cashapp','paypal','zelle')),
          handle TEXT NOT NULL,
          is_default INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        )`,
        `INSERT INTO payment_methods_new SELECT * FROM payment_methods`,
        `DROP TABLE payment_methods`,
        `ALTER TABLE payment_methods_new RENAME TO payment_methods`,
      ],
      'write'
    );
  }

  if (!(await columnExists('settings', 'seller_zelle_handle'))) {
    await db.execute(`ALTER TABLE settings ADD COLUMN seller_zelle_handle TEXT NOT NULL DEFAULT ''`);
  }
  if (!(await columnExists('listings', 'external_platform'))) {
    await db.execute(`ALTER TABLE listings ADD COLUMN external_platform TEXT`);
  }
  if (!(await columnExists('listings', 'external_listing_url'))) {
    await db.execute(`ALTER TABLE listings ADD COLUMN external_listing_url TEXT`);
  }

  await db.execute(`
    CREATE TABLE IF NOT EXISTS listing_images (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
      image_path TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    )
  `);

  // Backfill: any listing that still only has the old single image_path and
  // has no rows in listing_images yet gets that image migrated in as position 0.
  const unmigratedResult = await db.execute(`
    SELECT listings.id, listings.image_path, listings.created_at
    FROM listings
    LEFT JOIN listing_images ON listing_images.listing_id = listings.id
    WHERE listings.image_path IS NOT NULL AND listing_images.id IS NULL
  `);
  for (const row of unmigratedResult.rows) {
    await db.execute({
      sql: `INSERT INTO listing_images (listing_id, image_path, position, created_at) VALUES (?, ?, 0, ?)`,
      args: [row.id, row.image_path, row.created_at],
    });
  }
}

async function seedIfNeeded() {
  const userCountResult = await db.execute('SELECT COUNT(*) AS c FROM users');
  const userCount = Number(userCountResult.rows[0].c);
  if (userCount === 0) {
    const username = process.env.ADMIN_USERNAME || 'admin';
    const email = process.env.ADMIN_EMAIL || 'admin@example.com';
    const password = process.env.ADMIN_PASSWORD || 'changeme123';
    const hash = bcrypt.hashSync(password, 10);
    await db.execute({
      sql: `INSERT INTO users (username, email, password_hash, is_seller, created_at)
            VALUES (?, ?, ?, 1, ?)`,
      args: [username, email, hash, new Date().toISOString()],
    });

    console.warn('========================================================');
    console.warn(' SEEDED SELLER ACCOUNT (CHANGE THIS PASSWORD IMMEDIATELY)');
    console.warn(` Username: ${username}`);
    console.warn(` Email:    ${email}`);
    console.warn(` Password: ${password}`);
    console.warn(' Log in and update your credentials/settings right away.');
    console.warn('========================================================');
  }

  const settingsRowResult = await db.execute('SELECT id FROM settings WHERE id = 1');
  if (settingsRowResult.rows.length === 0) {
    await db.execute({
      sql: `INSERT INTO settings (id, store_name, whatnot_url, instagram_url, other_url, seller_cashapp_tag, seller_paypal_link, hero_image_path, updated_at)
            VALUES (1, 'AerialActionFigureShop', '', '', '', '', '', '', ?)`,
      args: [new Date().toISOString()],
    });
  }
}

const ready = (async () => {
  await applyPragmas();
  await migrate();
  await seedIfNeeded();
})();

db.ready = ready;

module.exports = db;
