const app = document.querySelector('#app');
const state = {
  token: localStorage.getItem('rackpop_token'),
  user: null,
  page: 'overview',
  cart: [],
  search: '',
  receipt: null,
  message: '',
  error: false
};

const money = (value) => new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(Number(value || 0));
const date = (value) => value ? new Date(value).toLocaleDateString('id-ID') : '—';
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

async function api(url, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const response = await fetch(url, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'The request could not be completed.');
  return data;
}

function notify(message, error = false) {
  state.message = message;
  state.error = error;
}

function shell(content) {
  const links = state.user.role === 'Admin'
    ? [['overview', 'Overview'], ['rentals', 'Rack rentals'], ['items', 'Item approvals'], ['payouts', 'Payouts'], ['catalog', 'Rack & group catalog']]
    : state.user.role === 'Tenant'
      ? [['overview', 'Overview'], ['rentals', 'Rent a rack'], ['items', 'My items'], ['sales', 'Sales & payouts']]
      : [['overview', 'Point of sale']];
  app.innerHTML = `
    <div class="layout">
      <aside class="sidebar">
        <a class="brand" href="#"><span class="brand-icon">R</span><span>rackpop<small>COLLECT • CONNECT • SELL</small></span></a>
        <div class="side-label">WORKSPACE</div>
        <nav>${links.map(([page, label]) => `<button class="nav-link ${state.page === page ? 'active' : ''}" data-page="${page}"><span class="nav-dot"></span>${label}</button>`).join('')}</nav>
        <div class="sidebar-bottom"><span class="avatar">${esc(state.user.name.slice(0, 1).toUpperCase())}</span><div class="user-meta"><strong>${esc(state.user.name)}</strong><small>${esc(state.user.role)}</small></div><button class="logout" id="logout" title="Sign out">↗</button></div>
      </aside>
      <main class="main">
        <header class="topbar"><div><span class="eyebrow">RACKPOP MANAGEMENT</span><h1>${esc(pageTitle())}</h1></div><span class="today">${new Date().toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</span></header>
        ${state.message ? `<div class="alert ${state.error ? 'alert-error' : ''}">${esc(state.message)}<button id="dismiss-alert" aria-label="Dismiss">×</button></div>` : ''}
        <section id="page-content">${content}</section>
      </main>
    </div>`;
  app.querySelectorAll('[data-page]').forEach((button) => button.addEventListener('click', () => {
    state.page = button.dataset.page;
    state.message = '';
    loadPage();
  }));
  app.querySelector('#logout').addEventListener('click', logout);
  app.querySelector('#dismiss-alert')?.addEventListener('click', () => { state.message = ''; render(); });
}

function pageTitle() {
  const titles = { overview: state.user.role === 'Kasir' ? 'Point of sale' : 'Overview', rentals: state.user.role === 'Admin' ? 'Rack rentals' : 'Rent a rack', items: state.user.role === 'Admin' ? 'Item approvals' : 'My items', payouts: 'Tenant payouts', sales: 'Sales & payouts', catalog: 'Rack & group catalog' };
  return titles[state.page] || 'Overview';
}

function table(headers, rows, empty = 'Nothing here yet.') {
  return `<div class="table-wrap"><table><thead><tr>${headers.map((header) => `<th>${header}</th>`).join('')}</tr></thead><tbody>${rows || `<tr><td class="empty" colspan="${headers.length}">${empty}</td></tr>`}</tbody></table></div>`;
}

function status(value) {
  const kind = String(value || '').toLowerCase();
  return `<span class="pill pill-${esc(kind)}">${esc(value)}</span>`;
}

function metric(label, value, caption, icon) {
  return `<article class="metric"><div class="metric-top"><span>${label}</span><span class="metric-icon">${icon}</span></div><strong>${value}</strong><small>${caption}</small></article>`;
}

async function loadPage() {
  const section = document.querySelector('#page-content');
  if (!section) return render();
  section.innerHTML = '<div class="loading">Loading your workspace…</div>';
  try {
    if (state.user.role === 'Admin') await adminPage(section);
    if (state.user.role === 'Tenant') await tenantPage(section);
    if (state.user.role === 'Kasir') await cashierPage(section);
  } catch (error) {
    notify(error.message, true);
    section.innerHTML = `<div class="panel"><span class="eyebrow">COULD NOT LOAD THIS VIEW</span><p class="hint">${esc(error.message)}</p><button class="button button-quiet" id="retry-page">Try again</button></div>`;
    section.querySelector('#retry-page').addEventListener('click', loadPage);
  }
}

async function adminPage(section) {
  if (state.page === 'overview') {
    const data = await api('/api/admin/overview');
    section.innerHTML = `<div class="metrics">
      ${metric('Sales today', money(data.sales_today), 'Gross sales volume', '↗')}
      ${metric('Available items', data.available_items, 'Ready for checkout', '◎')}
      ${metric('Pending rentals', data.pending_rentals, 'Awaiting your review', '⌂')}
      ${metric('Pending payouts', data.pending_payouts, 'Need processing', '₱')}
    </div><div class="welcome panel"><div><span class="eyebrow">YOUR STORE AT A GLANCE</span><h2>Good to see you, ${esc(state.user.name)}.</h2><p>Review incoming rack requests and approve consignment stock from one place.</p></div><span class="welcome-mark">R.</span></div>`;
    return;
  }
  if (state.page === 'rentals') {
    const records = await api('/api/admin/rentals');
    const rows = records.map((r) => `<tr><td><strong>${esc(r.store_name)}</strong><small>${esc(r.tenant_name)}</small></td><td>${esc(r.rack_code)} <small>${esc(r.zone_location)}</small></td><td>${date(r.start_date)} – ${date(r.end_date)}</td><td>${money(r.rental_fee)}</td><td>${status(r.status)}</td><td>${r.status === 'Pending' ? `<button class="button button-small" data-rental="${r.rental_id}" data-status="Active">Approve</button> <button class="button button-quiet button-small" data-rental="${r.rental_id}" data-status="Cancelled">Decline</button>` : '—'}</td></tr>`).join('');
    section.innerHTML = `<div class="section-heading"><div><span class="eyebrow">TENANT REQUESTS</span><h2>Rack rental applications</h2></div></div>${table(['TENANT', 'RACK', 'TERM', 'FEE', 'STATUS', 'ACTION'], rows)}`;
    section.querySelectorAll('[data-rental]').forEach((button) => button.addEventListener('click', async () => {
      try { await api(`/api/admin/rentals/${button.dataset.rental}`, { method: 'PATCH', body: JSON.stringify({ status: button.dataset.status }) }); notify(`Rental ${button.dataset.status.toLowerCase()}.`); await loadPage(); }
      catch (error) { notify(error.message, true); render(); }
    }));
    return;
  }
  if (state.page === 'items') {
    const records = await api('/api/admin/items');
    const rows = records.map((item) => `<tr><td><strong>${esc(item.item_name)}</strong><small>${esc(item.member_name || item.category)} · ${esc(item.group_name)}</small></td><td>${esc(item.store_name)}</td><td>${esc(item.rack_code)}</td><td>${money(item.base_price)} / ${money(item.selling_price)}</td><td><button class="button button-small" data-item="${item.item_id}" data-status="Available">Approve</button> <button class="button button-quiet button-small" data-item="${item.item_id}" data-status="Returned">Return</button></td></tr>`).join('');
    section.innerHTML = `<div class="section-heading"><div><span class="eyebrow">QUALITY CHECK</span><h2>Items waiting for approval</h2></div></div>${table(['ITEM', 'TENANT', 'RACK', 'BASE / ASKING', 'ACTION'], rows, 'No items need approval.')}`;
    section.querySelectorAll('[data-item]').forEach((button) => button.addEventListener('click', async () => {
      try { await api(`/api/admin/items/${button.dataset.item}`, { method: 'PATCH', body: JSON.stringify({ status: button.dataset.status }) }); notify(`Item ${button.dataset.status.toLowerCase()}.`); await loadPage(); }
      catch (error) { notify(error.message, true); render(); }
    }));
    return;
  }
  if (state.page === 'payouts') {
    const records = await api('/api/admin/payouts');
    const rows = records.map((p) => `<tr><td><strong>${esc(p.store_name)}</strong><small>${esc(p.tenant_name)}</small></td><td>${esc(p.item_name)}<small>Sale #${p.detail_id}</small></td><td>${money(p.amount)}</td><td>${status(p.status)}</td><td>${p.status === 'Pending' ? `<button class="button button-small" data-payout="${p.payout_id}">Mark paid</button>` : date(p.payout_date)}</td></tr>`).join('');
    section.innerHTML = `<div class="section-heading"><div><span class="eyebrow">TENANT SETTLEMENTS</span><h2>Payout requests</h2></div></div>${table(['TENANT', 'SOLD ITEM', 'AMOUNT', 'STATUS', 'ACTION'], rows, 'No payout requests.')}`;
    section.querySelectorAll('[data-payout]').forEach((button) => button.addEventListener('click', async () => {
      try { await api(`/api/admin/payouts/${button.dataset.payout}/complete`, { method: 'PATCH' }); notify('Payout marked as completed.'); await loadPage(); }
      catch (error) { notify(error.message, true); render(); }
    }));
    return;
  }
  if (state.page === 'catalog') {
    const [racks, groups] = await Promise.all([api('/api/racks'), api('/api/groups')]);
    section.innerHTML = `<div class="catalog-grid">
      <article class="panel"><span class="eyebrow">STORE FIXTURES</span><h2>Add a rack</h2><form id="rack-form" class="form-grid"><label>Rack code<input name="rack_code" maxlength="20" required></label><label>Zone<input name="zone_location" maxlength="50" required></label><label>Monthly fee<input name="monthly_fee" type="number" min="0" step="0.01" required></label><button class="button">Create rack</button></form><div class="card-list">${racks.map((rack) => `<div class="list-row"><strong>${esc(rack.rack_code)} <small>${esc(rack.zone_location)}</small></strong><span>${money(rack.monthly_fee)} / month <button class="button button-quiet button-small" data-edit-rack="${rack.rack_id}" data-code="${esc(rack.rack_code)}" data-zone="${esc(rack.zone_location)}" data-fee="${rack.monthly_fee}">Edit</button></span></div>`).join('')}</div></article>
      <article class="panel"><span class="eyebrow">COLLECTIONS</span><h2>Add a group</h2><form id="group-form" class="form-grid"><label>Group name<input name="group_name" maxlength="50" required></label><button class="button">Create group</button></form><div class="tag-list">${groups.map((group) => `<span class="tag">${esc(group.group_name)} <button class="text-button" data-edit-group="${group.group_id}" data-name="${esc(group.group_name)}" aria-label="Rename ${esc(group.group_name)}">✎</button></span>`).join('')}</div></article>
      </div>`;
    section.querySelector('#rack-form').addEventListener('submit', (event) => submitForm(event, async (form) => api('/api/admin/racks', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form))) }), 'Rack created.'));
    section.querySelector('#group-form').addEventListener('submit', (event) => submitForm(event, async (form) => api('/api/admin/groups', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form))) }), 'Group created.'));
    section.querySelectorAll('[data-edit-rack]').forEach((button) => button.addEventListener('click', async () => {
      const rackCode = window.prompt('Rack code', button.dataset.code);
      if (rackCode === null) return;
      const zone = window.prompt('Zone location', button.dataset.zone);
      if (zone === null) return;
      const fee = window.prompt('Monthly fee', button.dataset.fee);
      if (fee === null) return;
      try {
        await api(`/api/admin/racks/${button.dataset.editRack}`, { method: 'PATCH', body: JSON.stringify({ rack_code: rackCode, zone_location: zone, monthly_fee: Number(fee) }) });
        notify('Rack updated.');
        await loadPage();
      } catch (error) { notify(error.message, true); render(); }
    }));
    section.querySelectorAll('[data-edit-group]').forEach((button) => button.addEventListener('click', async () => {
      const groupName = window.prompt('Group name', button.dataset.name);
      if (groupName === null) return;
      try {
        await api(`/api/admin/groups/${button.dataset.editGroup}`, { method: 'PATCH', body: JSON.stringify({ group_name: groupName }) });
        notify('Group updated.');
        await loadPage();
      } catch (error) { notify(error.message, true); render(); }
    }));
  }
}

async function tenantPage(section) {
  if (state.page === 'overview') {
    const [dashboard, rentals] = await Promise.all([api('/api/tenant/dashboard'), api('/api/tenant/rentals')]);
    section.innerHTML = `<div class="metrics">
      ${metric('Available balance', money(dashboard.total_balance), 'Earned from sold items', '₱')}
      ${metric('Pending payouts', money(dashboard.pending_payouts), 'Awaiting store processing', '↗')}
      ${metric('Available items', dashboard.available_items, 'On your active racks', '◎')}
      ${metric('Items sold', dashboard.sold_items, 'Lifetime sales', '✓')}
    </div><div class="section-heading"><div><span class="eyebrow">YOUR SPACE</span><h2>${esc(dashboard.store_name)}</h2></div><button class="button button-quiet" data-go="rentals">Explore racks</button></div>
    ${table(['RACK', 'LOCATION', 'TERM', 'RENT', 'STATUS'], rentals.map((r) => `<tr><td><strong>${esc(r.rack_code)}</strong></td><td>${esc(r.zone_location)}</td><td>${date(r.start_date)} – ${date(r.end_date)}</td><td>${money(r.rental_fee)}</td><td>${status(r.status)}</td></tr>`).join(''), 'Request your first rack to get started.')}`;
    section.querySelector('[data-go="rentals"]').addEventListener('click', () => { state.page = 'rentals'; loadPage(); });
    return;
  }
  if (state.page === 'rentals') {
    const [racks, rentals] = await Promise.all([api('/api/racks'), api('/api/tenant/rentals')]);
    section.innerHTML = `<div class="catalog-grid"><article class="panel"><span class="eyebrow">NEW APPLICATION</span><h2>Find your shelf</h2><form id="rental-form" class="form-grid"><label>Available rack<select name="rack_id" required>${racks.filter((rack) => rack.available).map((rack) => `<option value="${rack.rack_id}">${esc(rack.rack_code)} · ${esc(rack.zone_location)} · ${money(rack.monthly_fee)}/mo</option>`).join('')}</select></label><label>Start date<input name="start_date" type="date" required></label><label>End date<input name="end_date" type="date" required></label><button class="button" ${racks.every((rack) => !rack.available) ? 'disabled' : ''}>Request rack</button></form><p class="hint">Requests are reviewed by the RackPop administrator before items can be listed.</p></article>
      <article class="panel"><span class="eyebrow">YOUR APPLICATIONS</span><h2>Rental history</h2><div class="card-list">${rentals.length ? rentals.map((r) => `<div class="list-row"><strong>${esc(r.rack_code)} · ${date(r.start_date)} – ${date(r.end_date)}<small>${money(r.rental_fee)}</small></strong>${status(r.status)}</div>`).join('') : '<p class="hint">No rack requests yet.</p>'}</div></article></div>`;
    section.querySelector('#rental-form').addEventListener('submit', (event) => submitForm(event, async (form) => api('/api/tenant/rentals', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form))) }), 'Rack request submitted.'));
    return;
  }
  if (state.page === 'items') {
    const [items, rentals, groups] = await Promise.all([api('/api/tenant/items'), api('/api/tenant/rentals'), api('/api/groups')]);
    const activeRentals = rentals.filter((r) => r.status === 'Active');
    const rows = items.map((item) => `<tr><td><strong>${esc(item.item_name)}</strong><small>${esc(item.member_name || item.category)} · ${esc(item.group_name)}</small></td><td>${esc(item.rack_code)}</td><td>${money(item.base_price)} / ${money(item.selling_price)}</td><td>${status(item.status)}</td></tr>`).join('');
    section.innerHTML = `<article class="panel form-panel"><div><span class="eyebrow">NEW CONSIGNMENT</span><h2>Submit an item</h2><p class="hint">Items are reviewed before appearing at the POS.</p></div><form id="item-form" class="form-grid form-wide">
      <label>Active rack<select name="rental_id" required>${activeRentals.map((r) => `<option value="${r.rental_id}">${esc(r.rack_code)}</option>`).join('')}</select></label>
      <label>Group<select name="group_id" required>${groups.map((g) => `<option value="${g.group_id}">${esc(g.group_name)}</option>`).join('')}</select></label>
      <label>Item name<input name="item_name" maxlength="150" required></label><label>Member (optional)<input name="member_name" maxlength="50"></label>
      <label>Category<select name="category" required>${['Photocard', 'Album', 'Merch', 'Accessory', 'Other'].map((value) => `<option>${value}</option>`).join('')}</select></label>
      <label>Condition<input name="condition_grade" maxlength="20" placeholder="Mint, near mint…" required></label>
      <label>Base price<input name="base_price" type="number" min="0" step="0.01" required></label><label>Selling price<input name="selling_price" type="number" min="0" step="0.01" required></label>
      <button class="button" ${activeRentals.length && groups.length ? '' : 'disabled'}>Submit for approval</button>
      </form></article><div class="section-heading"><div><span class="eyebrow">CONSIGNMENT INVENTORY</span><h2>Your items</h2></div></div>${table(['ITEM', 'RACK', 'BASE / ASKING', 'STATUS'], rows, 'No items submitted yet.')}`;
    section.querySelector('#item-form').addEventListener('submit', (event) => submitForm(event, async (form) => api('/api/tenant/items', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form))) }), 'Item submitted for approval.'));
    return;
  }
  if (state.page === 'sales') {
    const [sales, dashboard] = await Promise.all([api('/api/tenant/sales'), api('/api/tenant/dashboard')]);
    const rows = sales.map((sale) => `<tr><td>${date(sale.transaction_date)}</td><td><strong>${esc(sale.item_name)}</strong><small>Sale detail #${sale.detail_id}</small></td><td>${money(sale.selling_price)}</td><td>${money(sale.tenant_earning)}</td><td>${sale.payout_id ? status(sale.payout_status) : `<button class="button button-small" data-request-payout="${sale.detail_id}" ${Number(dashboard.total_balance) < Number(sale.tenant_earning) ? 'disabled title="Insufficient available balance"' : ''}>Request payout</button>`}</td></tr>`).join('');
    section.innerHTML = `<div class="balance-banner"><span>AVAILABLE TENANT BALANCE</span><strong>${money(dashboard.total_balance)}</strong><small>Pending payout amounts are reserved until processed.</small></div><div class="section-heading"><div><span class="eyebrow">ITEMIZED COMMISSION</span><h2>Sales activity</h2></div></div>${table(['DATE', 'SOLD ITEM', 'SALE PRICE', 'YOUR EARNING', 'PAYOUT'], rows, 'Your sold items will show here.')}`;
    section.querySelectorAll('[data-request-payout]').forEach((button) => button.addEventListener('click', async () => {
      try { await api('/api/tenant/payouts', { method: 'POST', body: JSON.stringify({ detail_id: Number(button.dataset.requestPayout) }) }); notify('Payout request submitted.'); await loadPage(); }
      catch (error) { notify(error.message, true); render(); }
    }));
  }
}

async function cashierPage(section) {
  const [items, groups] = await Promise.all([
    api(`/api/items?q=${encodeURIComponent(state.search)}`),
    api('/api/groups')
  ]);
  if (state.page !== 'overview') state.page = 'overview';
  const rows = items.map((item) => {
    const selected = state.cart.some((cartItem) => cartItem.item_id === item.item_id);
    return `<article class="product-card"><div class="product-meta"><span>${esc(item.group_name)}</span><span>${esc(item.rack_code)}</span></div><h3>${esc(item.item_name)}</h3><p>${esc(item.member_name || item.category)} · ${esc(item.store_name)}</p><div class="product-bottom"><strong>${money(item.selling_price)}</strong><button class="button ${selected ? 'button-quiet' : ''} button-small" data-add="${item.item_id}" ${selected ? 'disabled' : ''}>${selected ? 'Added' : 'Add to sale'}</button></div></article>`;
  }).join('');
  const cartTotal = state.cart.reduce((sum, item) => sum + Number(item.selling_price), 0);
  section.innerHTML = `<div class="pos-layout"><div><form id="search-form" class="search-bar"><span>⌕</span><input name="q" value="${esc(state.search)}" placeholder="Search item, group, rack, member…"><button class="button button-quiet">Search</button></form>
    <div class="filter-row"><span>${items.length} available item${items.length === 1 ? '' : 's'}</span><select id="group-filter"><option value="">All groups</option>${groups.map((group) => `<option>${esc(group.group_name)}</option>`).join('')}</select></div>
    <div class="product-grid">${rows || '<div class="empty-card">No available items match your search.</div>'}</div></div>
    <aside class="cart panel"><div class="cart-heading"><div><span class="eyebrow">CURRENT SALE</span><h2>Checkout</h2></div><span class="cart-count">${state.cart.length}</span></div>
      <div class="cart-items">${state.cart.map((item) => `<div class="cart-row"><div><strong>${esc(item.item_name)}</strong><small>${esc(item.group_name)} · ${esc(item.rack_code)}</small></div><span>${money(item.selling_price)}</span><button aria-label="Remove item" data-remove="${item.item_id}">×</button></div>`).join('') || '<p class="hint">Add products from the catalog to begin.</p>'}</div>
      <div class="cart-total"><span>Total</span><strong>${money(cartTotal)}</strong></div><form id="checkout-form"><label>Payment method<select name="payment_method"><option>Cash</option><option>QRIS</option><option>Transfer</option><option>Debit</option></select></label><button class="button button-full" ${state.cart.length ? '' : 'disabled'}>Complete checkout</button></form>
    </aside></div>
    ${state.receipt ? receiptMarkup(state.receipt) : ''}`;
  section.querySelector('#search-form').addEventListener('submit', (event) => {
    event.preventDefault();
    state.search = new FormData(event.currentTarget).get('q').trim();
    cashierPage(section);
  });
  section.querySelector('#group-filter').addEventListener('change', (event) => {
    const value = event.target.value;
    state.search = value;
    cashierPage(section);
  });
  section.querySelectorAll('[data-add]').forEach((button) => button.addEventListener('click', () => {
    const item = items.find((entry) => entry.item_id === Number(button.dataset.add));
    if (item) state.cart.push(item);
    cashierPage(section);
  }));
  section.querySelectorAll('[data-remove]').forEach((button) => button.addEventListener('click', () => {
    state.cart = state.cart.filter((item) => item.item_id !== Number(button.dataset.remove));
    cashierPage(section);
  }));
  section.querySelector('#checkout-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const paymentMethod = new FormData(event.currentTarget).get('payment_method');
      state.receipt = await api('/api/checkout', { method: 'POST', body: JSON.stringify({ item_ids: state.cart.map((item) => item.item_id), payment_method: paymentMethod }) });
      state.cart = [];
      notify('Sale completed successfully.');
      render();
    } catch (error) { notify(error.message, true); render(); }
  });
  section.querySelector('#print-receipt')?.addEventListener('click', () => window.print());
}

function receiptMarkup(receipt) {
  const transaction = receipt.transaction;
  return `<article class="receipt panel" id="receipt"><div><span class="eyebrow">RACKPOP · CUSTOMER RECEIPT</span><h2>Sale #${transaction.transaction_id}</h2><p>${date(transaction.transaction_date)} · ${esc(transaction.payment_method)}</p></div>
    ${receipt.items.map((item) => `<div class="list-row"><strong>${esc(item.item_name)}<small>${esc(item.group_name)} · ${esc(item.rack_code)}</small></strong><span>${money(item.selling_price)}</span></div>`).join('')}
    <div class="cart-total"><span>Total paid</span><strong>${money(transaction.total_amount)}</strong></div><button id="print-receipt" class="button button-quiet">Print receipt</button></article>`;
}

async function submitForm(event, action, successMessage) {
  event.preventDefault();
  const form = event.currentTarget;
  try {
    await action(form);
    notify(successMessage);
    await loadPage();
  } catch (error) { notify(error.message, true); render(); }
}

function renderLogin(register = false) {
  app.innerHTML = `<main class="auth-page"><section class="auth-card"><a class="brand auth-brand" href="#"><span class="brand-icon">R</span><span>rackpop<small>COLLECT • CONNECT • SELL</small></span></a><span class="eyebrow">${register ? 'JOIN OUR COMMUNITY' : 'WELCOME BACK'}</span><h1>${register ? 'Open your rack.' : 'Make room for good finds.'}</h1><p>${register ? 'Create your tenant account and bring your collection to life.' : 'Sign in to manage your store, rack, or next great find.'}</p>
    ${state.message ? `<div class="alert ${state.error ? 'alert-error' : ''}">${esc(state.message)}</div>` : ''}
    <form id="auth-form" class="form-grid">
      ${register ? '<label>Your name<input name="name" maxlength="100" required></label>' : ''}
      <label>Email address<input name="email" type="email" maxlength="100" autocomplete="email" required></label>
      <label>Password<input name="password" type="password" minlength="${register ? 10 : 1}" autocomplete="${register ? 'new-password' : 'current-password'}" required></label>
      ${register ? '<label>Store name<input name="store_name" maxlength="100" required></label><label>Bank name<input name="bank_name" maxlength="50" required></label><label>Bank account number<input name="bank_account" maxlength="50" required></label>' : ''}
      <button class="button button-full">${register ? 'Create tenant account' : 'Sign in'}</button>
    </form><button class="text-button" id="auth-toggle">${register ? 'Already have an account? Sign in' : 'Tenant? Create an account'}</button>
    ${!register ? '<p class="auth-note">Staff accounts are provisioned by a RackPop administrator.</p>' : ''}
    </section><div class="auth-art"><span>GOOD FINDS<br>LIVE HERE.</span><div class="art-circles"><i></i><i></i><i></i></div><small>THE COMMUNITY MARKETPLACE</small></div></main>`;
  app.querySelector('#auth-toggle').addEventListener('click', () => { state.message = ''; renderLogin(!register); });
  app.querySelector('#auth-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const formData = Object.fromEntries(new FormData(event.currentTarget));
    try {
      if (register) {
        await api('/api/auth/register', { method: 'POST', body: JSON.stringify(formData) });
        state.message = 'Account created. You can now sign in.';
        state.error = false;
        renderLogin(false);
        return;
      }
      const result = await api('/api/auth/login', { method: 'POST', body: JSON.stringify(formData) });
      state.token = result.token;
      state.user = result.user;
      localStorage.setItem('rackpop_token', result.token);
      state.page = 'overview';
      state.message = '';
      render();
    } catch (error) { state.message = error.message; state.error = true; renderLogin(register); }
  });
}

function logout() {
  state.token = null;
  state.user = null;
  localStorage.removeItem('rackpop_token');
  state.message = '';
  renderLogin();
}

async function render() {
  if (!state.token) return renderLogin();
  if (!state.user) {
    try { state.user = await api('/api/me'); }
    catch { logout(); return; }
  }
  shell('<div class="loading">Loading your workspace…</div>');
  await loadPage();
}

render();
