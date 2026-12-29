# AerialActionFigureShop

A WWE-action-figure-themed storefront. Single seller, any number of customers. Node.js + Express + SQLite (better-sqlite3), vanilla HTML/CSS/JS frontend — no build step, no framework.

## Setup

```bash
npm install
npm start
```

The server runs on **port 3000** by default (override with the `PORT` env var).

Open http://localhost:3000 in your browser.

## Seeded seller login

On first run (when the database is empty), a seller account is automatically created using these environment variables, with fallback defaults if unset:

- `ADMIN_USERNAME` (default: `admin`)
- `ADMIN_EMAIL` (default: `admin@example.com`)
- `ADMIN_PASSWORD` (default: `changeme123`)

These only apply the very first time the database is created (empty `users` table). After that, **log in and change your email/password from the "Account Settings" section on /account.html** — this is self-service now, no DB editing required.

## Payments are manual, not automated

CashApp, Zelle, and PayPal don't offer a simple API for an individual seller to auto-charge buyers, so this app does **not** process real payments and never stores card numbers. Instead:

1. A buyer clicks "Buy Now" on a listing.
2. The app reserves the inventory (decrements quantity) and creates an order with status `awaiting_payment`.
3. The buyer is shown the seller's CashApp `$cashtag`, PayPal.me link, and/or Zelle handle and is asked to send payment manually, referencing the order number.
4. The seller manually confirms payment was received and updates the order status (`paid` → `shipped`) from the Seller Orders page.

Listings can also optionally link out to an existing eBay, Mercari, or Whatnot listing (set when creating/editing a listing) — shown as an "Also listed on ___" button on the listing detail page.

Configure your store name, social links, and CashApp/PayPal/Zelle handles on **/settings.html** (seller-only) once the server is running.

## Project structure

- `server/` — Express app, routes, middleware, SQLite setup
- `public/` — static frontend (HTML/CSS/vanilla JS), served directly
- `uploads/` — uploaded listing images and hero image (gitignored)
- `data/` — SQLite database file (gitignored)

## Security notes

- Passwords are hashed with bcrypt; password hashes are never returned/logged.
- Sessions use an httpOnly, SameSite=Lax cookie (memory store — fine for local dev, not for multi-process production).
- All SQL uses parameterized statements via better-sqlite3 (no string concatenation).
- Every protected route is guarded by `requireAuth`/`requireSeller` middleware; listing/order edits also check row ownership server-side, independent of any client-supplied IDs.
- Uploaded images are validated by MIME type (jpeg/png/webp only) and size (5MB max) via multer, and stored under randomly generated filenames — original filenames are never trusted.
