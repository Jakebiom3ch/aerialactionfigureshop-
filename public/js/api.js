// Shared fetch helpers used across all pages.

async function apiRequest(path, options = {}) {
  const opts = {
    method: options.method || 'GET',
    credentials: 'same-origin',
    headers: {},
  };

  if (options.body !== undefined && !(options.body instanceof FormData)) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(options.body);
  } else if (options.body instanceof FormData) {
    opts.body = options.body; // let browser set multipart boundary
  }

  const res = await fetch(path, opts);
  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    data = null;
  }

  if (!res.ok) {
    const error = new Error((data && data.error) || `Request failed (${res.status})`);
    error.status = res.status;
    error.data = data;
    throw error;
  }

  return data;
}

const api = {
  get: (path) => apiRequest(path, { method: 'GET' }),
  post: (path, body) => apiRequest(path, { method: 'POST', body }),
  patch: (path, body) => apiRequest(path, { method: 'PATCH', body }),
  delete: (path) => apiRequest(path, { method: 'DELETE' }),
};

function formatPrice(cents) {
  return `$${(cents / 100).toFixed(2)}`;
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function getCurrentUser() {
  try {
    const data = await api.get('/api/auth/me');
    return data.user;
  } catch (e) {
    return null;
  }
}

async function renderHeader() {
  const headerEl = document.getElementById('site-header');
  if (!headerEl) return;

  const [user, settingsData] = await Promise.all([
    getCurrentUser(),
    api.get('/api/settings').catch(() => ({ settings: { store_name: 'AerialActionFigureShop' } })),
  ]);

  const settings = settingsData.settings;
  window.__storeSettings = settings;

  const isSeller = user && user.is_seller;

  const navLinks = [];
  navLinks.push('<a href="/index.html">Home</a>');
  if (isSeller) navLinks.push('<a href="/new-listing.html">New Listing</a>');
  if (isSeller) navLinks.push('<a href="/manage-listings.html">My Listings</a>');
  if (user) navLinks.push('<a href="/account.html">My Orders</a>');
  if (isSeller) navLinks.push('<a href="/seller-orders.html">Seller Orders</a>');
  if (user) navLinks.push('<a href="/account.html">Account</a>');
  if (isSeller) navLinks.push('<a href="/settings.html">Settings</a>');

  if (user) {
    navLinks.push(`<span>Hi, ${escapeHtml(user.username)}</span>`);
    navLinks.push('<button class="link-btn" id="logout-btn">Logout</button>');
  } else {
    navLinks.push('<a href="/login.html">Login</a>');
    navLinks.push('<a href="/signup.html">Sign Up</a>');
  }

  const socialLinks = [];
  if (settings.instagram_url) {
    socialLinks.push(`<a class="social-icon" href="${escapeHtml(settings.instagram_url)}" target="_blank" rel="noopener" title="Aerial's Instagram" aria-label="Aerial's Instagram">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1.1" fill="currentColor" stroke="none"/></svg>
      <span>Aerial's Instagram</span>
    </a>`);
  }
  if (settings.whatnot_url) {
    socialLinks.push(`<a class="social-icon" href="${escapeHtml(settings.whatnot_url)}" target="_blank" rel="noopener" title="Aerial's Whatnot" aria-label="Aerial's Whatnot">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 8l3 10h2l3-7 3 7h2l3-10"/><path d="M8 4l-1 2M16 4l1 2"/></svg>
      <span>Aerial's Whatnot</span>
    </a>`);
  }
  if (settings.other_url) {
    socialLinks.push(`<a class="social-icon" href="${escapeHtml(settings.other_url)}" target="_blank" rel="noopener" title="More">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 8v4l3 2"/></svg>
      <span>More</span>
    </a>`);
  }

  headerEl.innerHTML = `
    <div class="header-inner">
      <a class="store-name" href="/index.html">${escapeHtml(settings.store_name || 'AerialActionFigureShop').split(' ').map((w,i)=> i===0 ? `<span>${escapeHtml(w)}</span>` : escapeHtml(w)).join(' ')}</a>
      <nav class="main-nav">${navLinks.join('')}</nav>
      ${socialLinks.length ? `<div class="header-social">${socialLinks.join('')}</div>` : ''}
    </div>
  `;

  const logoutBtn = document.getElementById('logout-btn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      await api.post('/api/auth/logout');
      window.location.href = '/index.html';
    });
  }

  return { user, settings };
}

async function renderFooter() {
  const footerEl = document.getElementById('site-footer');
  if (!footerEl) return;

  const settings = window.__storeSettings || (await api.get('/api/settings')).settings;

  const links = [];
  if (settings.instagram_url) links.push(`<a href="${escapeHtml(settings.instagram_url)}" target="_blank" rel="noopener">Aerial's Instagram</a>`);
  if (settings.whatnot_url) links.push(`<a href="${escapeHtml(settings.whatnot_url)}" target="_blank" rel="noopener">Aerial's Whatnot</a>`);
  if (settings.other_url) links.push(`<a href="${escapeHtml(settings.other_url)}" target="_blank" rel="noopener">More</a>`);

  footerEl.innerHTML = `
    <div>${escapeHtml(settings.store_name || 'AerialActionFigureShop')} &mdash; Manual payment via CashApp/PayPal, confirmed by the seller.</div>
    <div style="margin-top:10px;">${links.join('')}</div>
  `;
}
