require('dotenv').config();

const express = require('express');
const helmet = require('helmet');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const path = require('path');
const { getPool, sql } = require('./src/db');
const { requireAuth, requireRole } = require('./src/auth');

const app = express();
const port = Number(process.env.PORT || 3000);

app.use(helmet());
app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public')));

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function integerId(value, label) {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw badRequest(`${label} must be a positive integer.`);
  return id;
}

function requiredText(value, label, maxLength) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    throw badRequest(`${label} is required and must be at most ${maxLength} characters.`);
  }
  return value.trim();
}

function validDate(value, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      Number.isNaN(Date.parse(value)) || new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) !== value) {
    throw badRequest(`${label} must be a valid date in YYYY-MM-DD format.`);
  }
  return value;
}

function validAmount(value, label) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0 || amount > 9999999999.99 ||
      Math.abs(Math.round(amount * 100) - amount * 100) > 1e-8) {
    throw badRequest(`${label} must be between 0 and 9,999,999,999.99 with at most two decimal places.`);
  }
  return amount;
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

app.get('/api/health', asyncRoute(async (_req, res) => {
  const pool = await getPool();
  await pool.request().query('SELECT 1 AS ok');
  res.json({ status: 'ok' });
}));

app.post('/api/auth/register', asyncRoute(async (req, res) => {
  const name = requiredText(req.body.name, 'Name', 100);
  const email = requiredText(req.body.email, 'Email', 100).toLowerCase();
  const password = req.body.password;
  const storeName = requiredText(req.body.store_name, 'Store name', 100);
  const bankName = requiredText(req.body.bank_name, 'Bank name', 50);
  const bankAccount = requiredText(req.body.bank_account, 'Bank account', 50);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw badRequest('Enter a valid email address.');
  if (typeof password !== 'string' || password.length < 10) throw badRequest('Password must be at least 10 characters.');

  const pool = await getPool();
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    const hash = await bcrypt.hash(password, 12);
    const user = await new sql.Request(transaction)
      .input('name', sql.VarChar(100), name)
      .input('email', sql.VarChar(100), email)
      .input('password', sql.VarChar(255), hash)
      .query("INSERT dbo.tbUsers (name, email, password, role) OUTPUT INSERTED.user_id VALUES (@name, @email, @password, 'Tenant')");
    const userId = user.recordset[0].user_id;
    const tenant = await new sql.Request(transaction)
      .input('user_id', sql.Int, userId)
      .input('store_name', sql.VarChar(100), storeName)
      .input('bank_name', sql.VarChar(50), bankName)
      .input('bank_account', sql.VarChar(50), bankAccount)
      .query('INSERT dbo.tbTenants (user_id, store_name, bank_name, bank_account) OUTPUT INSERTED.tenant_id VALUES (@user_id, @store_name, @bank_name, @bank_account)');
    await transaction.commit();
    res.status(201).json({ message: 'Tenant account created.', tenant_id: tenant.recordset[0].tenant_id });
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}));

app.post('/api/auth/login', asyncRoute(async (req, res) => {
  const email = requiredText(req.body.email, 'Email', 100).toLowerCase();
  const password = req.body.password;
  if (typeof password !== 'string' || !password) throw badRequest('Password is required.');

  const pool = await getPool();
  const result = await pool.request()
    .input('email', sql.VarChar(100), email)
    .query('SELECT user_id, name, email, password, role FROM dbo.tbUsers WHERE email = @email');
  const user = result.recordset[0];
  if (!user || !(await bcrypt.compare(password, user.password))) {
    return res.status(401).json({ error: 'Email or password is incorrect.' });
  }
  const token = jwt.sign(
    { user_id: user.user_id, name: user.name, email: user.email, role: user.role },
    process.env.JWT_SECRET,
    { expiresIn: '12h' }
  );
  res.json({ token, user: { user_id: user.user_id, name: user.name, email: user.email, role: user.role } });
}));

app.get('/api/me', requireAuth, asyncRoute(async (req, res) => {
  const pool = await getPool();
  const result = await pool.request()
    .input('user_id', sql.Int, req.user.user_id)
    .query(`SELECT u.user_id, u.name, u.email, u.role, t.tenant_id, t.store_name, t.total_balance
            FROM dbo.tbUsers u LEFT JOIN dbo.tbTenants t ON t.user_id = u.user_id
            WHERE u.user_id = @user_id`);
  if (!result.recordset[0]) return res.status(401).json({ error: 'Account no longer exists.' });
  res.json(result.recordset[0]);
}));

app.get('/api/groups', requireAuth, asyncRoute(async (_req, res) => {
  const pool = await getPool();
  const result = await pool.request().query('SELECT group_id, group_name FROM dbo.tbGroups ORDER BY group_name');
  res.json(result.recordset);
}));

app.get('/api/racks', requireAuth, asyncRoute(async (_req, res) => {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT rack.rack_id, rack.rack_code, rack.zone_location, rack.monthly_fee,
      CAST(CASE WHEN EXISTS (
        SELECT 1 FROM dbo.tbRackRentals rental
        WHERE rental.rack_id = rack.rack_id AND rental.status IN ('Pending', 'Active')
          AND rental.start_date <= CAST(GETDATE() AS DATE) AND rental.end_date > CAST(GETDATE() AS DATE)
      ) THEN 0 ELSE 1 END AS BIT) AS available
    FROM dbo.tbRacks rack ORDER BY rack.rack_code`);
  res.json(result.recordset);
}));

app.get('/api/items', requireAuth, requireRole('Kasir'), asyncRoute(async (req, res) => {
  const pool = await getPool();
  const request = pool.request();
  const filters = ["item.status = 'Available'"];
  if (typeof req.query.q === 'string' && req.query.q.trim()) {
    request.input('q', sql.VarChar(150), `%${req.query.q.trim()}%`);
    filters.push('(item.item_name LIKE @q OR grp.group_name LIKE @q OR rack.rack_code LIKE @q OR item.member_name LIKE @q)');
  }
  if (typeof req.query.rack_code === 'string' && req.query.rack_code.trim()) {
    request.input('rack_code', sql.VarChar(20), req.query.rack_code.trim());
    filters.push('rack.rack_code = @rack_code');
  }
  if (typeof req.query.group_name === 'string' && req.query.group_name.trim()) {
    request.input('group_name', sql.VarChar(50), req.query.group_name.trim());
    filters.push('grp.group_name = @group_name');
  }
  const result = await request.query(`
    SELECT item.item_id, item.item_name, item.member_name, item.category, item.condition_grade,
      item.selling_price, grp.group_name, rack.rack_code, tenant.store_name
    FROM dbo.tbItems item
    JOIN dbo.tbGroups grp ON grp.group_id = item.group_id
    JOIN dbo.tbRackRentals rental ON rental.rental_id = item.rental_id AND rental.status = 'Active'
      AND rental.start_date <= CAST(GETDATE() AS DATE) AND rental.end_date >= CAST(GETDATE() AS DATE)
    JOIN dbo.tbRacks rack ON rack.rack_id = rental.rack_id
    JOIN dbo.tbTenants tenant ON tenant.tenant_id = rental.tenant_id
    WHERE ${filters.join(' AND ')}
    ORDER BY grp.group_name, item.item_name`);
  res.json(result.recordset);
}));

app.post('/api/checkout', requireAuth, requireRole('Kasir'), asyncRoute(async (req, res) => {
  const paymentMethod = req.body.payment_method;
  const itemIds = req.body.item_ids;
  if (!['Cash', 'QRIS', 'Transfer', 'Debit'].includes(paymentMethod)) throw badRequest('Choose a valid payment method.');
  if (!Array.isArray(itemIds) || itemIds.length < 1 || itemIds.length > 100) {
    throw badRequest('Checkout requires between 1 and 100 items.');
  }
  const ids = itemIds.map((id) => integerId(id, 'Item ID'));
  if (new Set(ids).size !== ids.length) throw badRequest('An item can only appear once in a checkout.');

  const table = new sql.Table('dbo.CheckoutItemType');
  table.columns.add('item_id', sql.Int, { nullable: false });
  for (const id of ids) table.rows.add(id);

  const pool = await getPool();
  const result = await pool.request()
    .input('cashier_user_id', sql.Int, req.user.user_id)
    .input('payment_method', sql.VarChar(10), paymentMethod)
    .input('items', table)
    .execute('dbo.usp_Checkout');
  res.status(201).json({ transaction: result.recordsets[0][0], items: result.recordsets[1] });
}));

app.get('/api/transactions/:id', requireAuth, requireRole('Kasir', 'Admin'), asyncRoute(async (req, res) => {
  const transactionId = integerId(req.params.id, 'Transaction ID');
  const pool = await getPool();
  const result = await pool.request()
    .input('transaction_id', sql.Int, transactionId)
    .query(`
      SELECT sale.transaction_id, sale.total_amount, sale.payment_method, sale.transaction_date,
        detail.detail_id, detail.item_id, item.item_name, item.member_name, grp.group_name,
        detail.selling_price, detail.store_commission, detail.tenant_earning
      FROM dbo.tbSalesTransactions sale
      JOIN dbo.tbTransactionDetails detail ON detail.transaction_id = sale.transaction_id
      JOIN dbo.tbItems item ON item.item_id = detail.item_id
      JOIN dbo.tbGroups grp ON grp.group_id = item.group_id
      WHERE sale.transaction_id = @transaction_id
      ORDER BY detail.detail_id`);
  if (!result.recordset.length) return res.status(404).json({ error: 'Receipt not found.' });
  res.json({ transaction: result.recordset[0], items: result.recordset });
}));

app.get('/api/tenant/dashboard', requireAuth, requireRole('Tenant'), asyncRoute(async (req, res) => {
  const pool = await getPool();
  const result = await pool.request()
    .input('user_id', sql.Int, req.user.user_id)
    .query(`
      SELECT t.tenant_id, t.store_name, t.total_balance,
        COALESCE((SELECT SUM(p.amount) FROM dbo.tbPayouts p WHERE p.tenant_id = t.tenant_id AND p.status = 'Pending'), 0) AS pending_payouts,
        (SELECT COUNT(*) FROM dbo.tbItems i JOIN dbo.tbRackRentals r ON r.rental_id = i.rental_id WHERE r.tenant_id = t.tenant_id AND i.status = 'Available' AND r.status = 'Active' AND r.start_date <= CAST(GETDATE() AS DATE) AND r.end_date >= CAST(GETDATE() AS DATE)) AS available_items,
        (SELECT COUNT(*) FROM dbo.tbItems i JOIN dbo.tbRackRentals r ON r.rental_id = i.rental_id WHERE r.tenant_id = t.tenant_id AND i.status = 'Sold') AS sold_items
      FROM dbo.tbTenants t WHERE t.user_id = @user_id`);
  if (!result.recordset[0]) return res.status(404).json({ error: 'Tenant profile not found.' });
  res.json(result.recordset[0]);
}));

app.get('/api/tenant/items', requireAuth, requireRole('Tenant'), asyncRoute(async (req, res) => {
  const pool = await getPool();
  const result = await pool.request()
    .input('user_id', sql.Int, req.user.user_id)
    .query(`
      SELECT item.item_id, item.item_name, item.member_name, item.category, item.condition_grade,
        item.base_price, item.selling_price, item.status, grp.group_name, rack.rack_code
      FROM dbo.tbItems item
      JOIN dbo.tbGroups grp ON grp.group_id = item.group_id
      JOIN dbo.tbRackRentals rental ON rental.rental_id = item.rental_id
      JOIN dbo.tbRacks rack ON rack.rack_id = rental.rack_id
      JOIN dbo.tbTenants tenant ON tenant.tenant_id = rental.tenant_id
      WHERE tenant.user_id = @user_id ORDER BY item.item_id DESC`);
  res.json(result.recordset);
}));

app.get('/api/tenant/sales', requireAuth, requireRole('Tenant'), asyncRoute(async (req, res) => {
  const pool = await getPool();
  const result = await pool.request()
    .input('user_id', sql.Int, req.user.user_id)
    .query(`
      SELECT detail.detail_id, detail.item_id, item.item_name, sale.transaction_date,
        detail.selling_price, detail.store_commission, detail.tenant_earning,
        payout.payout_id, payout.status AS payout_status
      FROM dbo.tbTransactionDetails detail
      JOIN dbo.tbSalesTransactions sale ON sale.transaction_id = detail.transaction_id
      JOIN dbo.tbItems item ON item.item_id = detail.item_id
      JOIN dbo.tbRackRentals rental ON rental.rental_id = item.rental_id
      JOIN dbo.tbTenants tenant ON tenant.tenant_id = rental.tenant_id
      LEFT JOIN dbo.tbPayouts payout ON payout.detail_id = detail.detail_id
      WHERE tenant.user_id = @user_id ORDER BY sale.transaction_date DESC`);
  res.json(result.recordset);
}));

app.post('/api/tenant/rentals', requireAuth, requireRole('Tenant'), asyncRoute(async (req, res) => {
  const rackId = integerId(req.body.rack_id, 'Rack ID');
  const startDate = validDate(req.body.start_date, 'Start date');
  const endDate = validDate(req.body.end_date, 'End date');
  if (endDate <= startDate) throw badRequest('End date must be after start date.');
  const pool = await getPool();
  const result = await pool.request()
    .input('user_id', sql.Int, req.user.user_id)
    .query('SELECT tenant_id FROM dbo.tbTenants WHERE user_id = @user_id');
  if (!result.recordset[0]) return res.status(404).json({ error: 'Tenant profile not found.' });

  const rental = await pool.request()
    .input('tenant_id', sql.Int, result.recordset[0].tenant_id)
    .input('rack_id', sql.Int, rackId)
    .input('start_date', sql.Date, new Date(`${startDate}T00:00:00.000Z`))
    .input('end_date', sql.Date, new Date(`${endDate}T00:00:00.000Z`))
    .execute('dbo.usp_RequestRackRental');
  res.status(201).json(rental.recordset[0]);
}));

app.post('/api/tenant/items', requireAuth, requireRole('Tenant'), asyncRoute(async (req, res) => {
  const rentalId = integerId(req.body.rental_id, 'Rental ID');
  const groupId = integerId(req.body.group_id, 'Group ID');
  const name = requiredText(req.body.item_name, 'Item name', 150);
  const category = req.body.category;
  const condition = requiredText(req.body.condition_grade, 'Condition', 20);
  const memberName = req.body.member_name ? requiredText(req.body.member_name, 'Member name', 50) : null;
  const basePrice = validAmount(req.body.base_price, 'Base price');
  const sellingPrice = validAmount(req.body.selling_price, 'Selling price');
  if (!['Photocard', 'Album', 'Merch', 'Accessory', 'Other'].includes(category)) throw badRequest('Choose a valid item category.');
  const pool = await getPool();
  const result = await pool.request()
    .input('user_id', sql.Int, req.user.user_id)
    .input('rental_id', sql.Int, rentalId)
    .input('group_id', sql.Int, groupId)
    .input('item_name', sql.VarChar(150), name)
    .input('member_name', sql.VarChar(50), memberName)
    .input('category', sql.VarChar(20), category)
    .input('condition_grade', sql.VarChar(20), condition)
    .input('base_price', sql.Decimal(12, 2), basePrice)
    .input('selling_price', sql.Decimal(12, 2), sellingPrice)
    .query(`
      INSERT dbo.tbItems (rental_id, group_id, item_name, member_name, category, condition_grade, base_price, selling_price)
      OUTPUT INSERTED.item_id, INSERTED.status
      SELECT rental.rental_id, @group_id, @item_name, @member_name, @category, @condition_grade, @base_price, @selling_price
      FROM dbo.tbRackRentals rental
      JOIN dbo.tbTenants tenant ON tenant.tenant_id = rental.tenant_id
      JOIN dbo.tbGroups item_group ON item_group.group_id = @group_id
      WHERE rental.rental_id = @rental_id AND tenant.user_id = @user_id AND rental.status = 'Active'
        AND rental.start_date <= CAST(GETDATE() AS DATE) AND rental.end_date >= CAST(GETDATE() AS DATE)`);
  if (!result.recordset.length) throw badRequest('Choose one of your active rack rentals.');
  res.status(201).json(result.recordset[0]);
}));

app.post('/api/tenant/payouts', requireAuth, requireRole('Tenant'), asyncRoute(async (req, res) => {
  const detailId = integerId(req.body.detail_id, 'Sale detail ID');
  const pool = await getPool();
  const tenant = await pool.request()
    .input('user_id', sql.Int, req.user.user_id)
    .query('SELECT tenant_id FROM dbo.tbTenants WHERE user_id = @user_id');
  if (!tenant.recordset[0]) return res.status(404).json({ error: 'Tenant profile not found.' });
  const result = await pool.request()
    .input('tenant_id', sql.Int, tenant.recordset[0].tenant_id)
    .input('detail_id', sql.Int, detailId)
    .execute('dbo.usp_RequestPayout');
  res.status(201).json(result.recordset[0]);
}));

app.get('/api/tenant/rentals', requireAuth, requireRole('Tenant'), asyncRoute(async (req, res) => {
  const pool = await getPool();
  const result = await pool.request().input('user_id', sql.Int, req.user.user_id).query(`
    SELECT rental.rental_id, rental.status, rental.start_date, rental.end_date, rental.rental_fee,
      rental.commission_rate, rack.rack_code, rack.zone_location
    FROM dbo.tbRackRentals rental
    JOIN dbo.tbRacks rack ON rack.rack_id = rental.rack_id
    JOIN dbo.tbTenants tenant ON tenant.tenant_id = rental.tenant_id
    WHERE tenant.user_id = @user_id ORDER BY rental.rental_id DESC`);
  res.json(result.recordset);
}));

app.get('/api/admin/overview', requireAuth, requireRole('Admin'), asyncRoute(async (_req, res) => {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT
      (SELECT COUNT(*) FROM dbo.tbTenants) AS tenants,
      (SELECT COUNT(*) FROM dbo.tbItems WHERE status = 'Available') AS available_items,
      (SELECT COUNT(*) FROM dbo.tbRackRentals WHERE status = 'Pending') AS pending_rentals,
      (SELECT COUNT(*) FROM dbo.tbItems WHERE status = 'Pending') AS pending_items,
      (SELECT COUNT(*) FROM dbo.tbPayouts WHERE status = 'Pending') AS pending_payouts,
      COALESCE((SELECT SUM(total_amount) FROM dbo.tbSalesTransactions WHERE transaction_date >= CONVERT(date, GETDATE())), 0) AS sales_today`);
  res.json(result.recordset[0]);
}));

app.post('/api/admin/racks', requireAuth, requireRole('Admin'), asyncRoute(async (req, res) => {
  const rackCode = requiredText(req.body.rack_code, 'Rack code', 20);
  const zone = requiredText(req.body.zone_location, 'Zone', 50);
  const monthlyFee = validAmount(req.body.monthly_fee, 'Monthly fee');
  const pool = await getPool();
  const result = await pool.request()
    .input('rack_code', sql.VarChar(20), rackCode)
    .input('zone_location', sql.VarChar(50), zone)
    .input('monthly_fee', sql.Decimal(12, 2), monthlyFee)
    .query('INSERT dbo.tbRacks (rack_code, zone_location, monthly_fee) OUTPUT INSERTED.* VALUES (@rack_code, @zone_location, @monthly_fee)');
  res.status(201).json(result.recordset[0]);
}));

app.patch('/api/admin/racks/:id', requireAuth, requireRole('Admin'), asyncRoute(async (req, res) => {
  const rackId = integerId(req.params.id, 'Rack ID');
  const rackCode = requiredText(req.body.rack_code, 'Rack code', 20);
  const zone = requiredText(req.body.zone_location, 'Zone', 50);
  const monthlyFee = validAmount(req.body.monthly_fee, 'Monthly fee');
  const pool = await getPool();
  const result = await pool.request()
    .input('rack_id', sql.Int, rackId)
    .input('rack_code', sql.VarChar(20), rackCode)
    .input('zone_location', sql.VarChar(50), zone)
    .input('monthly_fee', sql.Decimal(12, 2), monthlyFee)
    .query(`UPDATE dbo.tbRacks SET rack_code = @rack_code, zone_location = @zone_location, monthly_fee = @monthly_fee
            OUTPUT INSERTED.rack_id, INSERTED.rack_code, INSERTED.zone_location, INSERTED.monthly_fee
            WHERE rack_id = @rack_id`);
  if (!result.recordset.length) return res.status(404).json({ error: 'Rack not found.' });
  res.json(result.recordset[0]);
}));

app.post('/api/admin/groups', requireAuth, requireRole('Admin'), asyncRoute(async (req, res) => {
  const groupName = requiredText(req.body.group_name, 'Group name', 50);
  const pool = await getPool();
  const result = await pool.request()
    .input('group_name', sql.VarChar(50), groupName)
    .query('INSERT dbo.tbGroups (group_name) OUTPUT INSERTED.* VALUES (@group_name)');
  res.status(201).json(result.recordset[0]);
}));

app.patch('/api/admin/groups/:id', requireAuth, requireRole('Admin'), asyncRoute(async (req, res) => {
  const groupId = integerId(req.params.id, 'Group ID');
  const groupName = requiredText(req.body.group_name, 'Group name', 50);
  const pool = await getPool();
  const result = await pool.request()
    .input('group_id', sql.Int, groupId)
    .input('group_name', sql.VarChar(50), groupName)
    .query(`UPDATE dbo.tbGroups SET group_name = @group_name
            OUTPUT INSERTED.group_id, INSERTED.group_name
            WHERE group_id = @group_id`);
  if (!result.recordset.length) return res.status(404).json({ error: 'Group not found.' });
  res.json(result.recordset[0]);
}));

app.get('/api/admin/rentals', requireAuth, requireRole('Admin'), asyncRoute(async (_req, res) => {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT rental.rental_id, rental.status, rental.start_date, rental.end_date, rental.rental_fee,
      rental.commission_rate, rack.rack_code, rack.zone_location, tenant.store_name, u.name AS tenant_name
    FROM dbo.tbRackRentals rental
    JOIN dbo.tbRacks rack ON rack.rack_id = rental.rack_id
    JOIN dbo.tbTenants tenant ON tenant.tenant_id = rental.tenant_id
    JOIN dbo.tbUsers u ON u.user_id = tenant.user_id
    ORDER BY CASE rental.status WHEN 'Pending' THEN 0 ELSE 1 END, rental.rental_id DESC`);
  res.json(result.recordset);
}));

app.patch('/api/admin/rentals/:id', requireAuth, requireRole('Admin'), asyncRoute(async (req, res) => {
  const rentalId = integerId(req.params.id, 'Rental ID');
  const status = req.body.status;
  if (!['Active', 'Cancelled'].includes(status)) throw badRequest('Rental status must be Active or Cancelled.');
  const pool = await getPool();
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const result = await new sql.Request(transaction)
      .input('rental_id', sql.Int, rentalId)
      .input('status', sql.VarChar(10), status)
      .query(`
        UPDATE target SET status = @status
        OUTPUT INSERTED.rental_id, INSERTED.status
        FROM dbo.tbRackRentals target WITH (UPDLOCK, HOLDLOCK)
        WHERE target.rental_id = @rental_id AND target.status = 'Pending'
          AND (@status <> 'Active' OR NOT EXISTS (
            SELECT 1 FROM dbo.tbRackRentals other WITH (UPDLOCK, HOLDLOCK)
            WHERE other.rack_id = target.rack_id AND other.rental_id <> target.rental_id
              AND other.status = 'Active' AND other.start_date < target.end_date AND other.end_date > target.start_date
          ))`);
    if (!result.recordset.length) throw badRequest('Rental is no longer pending or conflicts with another active rental.');
    await transaction.commit();
    res.json(result.recordset[0]);
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}));

app.get('/api/admin/items', requireAuth, requireRole('Admin'), asyncRoute(async (_req, res) => {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT item.item_id, item.item_name, item.member_name, item.category, item.condition_grade,
      item.base_price, item.selling_price, item.status, grp.group_name, rack.rack_code, tenant.store_name
    FROM dbo.tbItems item
    JOIN dbo.tbGroups grp ON grp.group_id = item.group_id
    JOIN dbo.tbRackRentals rental ON rental.rental_id = item.rental_id
    JOIN dbo.tbRacks rack ON rack.rack_id = rental.rack_id
    JOIN dbo.tbTenants tenant ON tenant.tenant_id = rental.tenant_id
    WHERE item.status = 'Pending' ORDER BY item.item_id`);
  res.json(result.recordset);
}));

app.patch('/api/admin/items/:id', requireAuth, requireRole('Admin'), asyncRoute(async (req, res) => {
  const itemId = integerId(req.params.id, 'Item ID');
  const status = req.body.status;
  if (!['Available', 'Returned'].includes(status)) throw badRequest('Item status must be Available or Returned.');
  const pool = await getPool();
  const result = await pool.request()
    .input('item_id', sql.Int, itemId)
    .input('status', sql.VarChar(10), status)
    .query(`
      UPDATE item SET status = @status
      OUTPUT INSERTED.item_id, INSERTED.status
      FROM dbo.tbItems item
      WHERE item.item_id = @item_id AND item.status = 'Pending'
        AND (@status <> 'Available' OR EXISTS (
          SELECT 1 FROM dbo.tbRackRentals rental
          WHERE rental.rental_id = item.rental_id AND rental.status = 'Active'
            AND rental.start_date <= CAST(GETDATE() AS DATE) AND rental.end_date >= CAST(GETDATE() AS DATE)
        ))`);
  if (!result.recordset.length) throw badRequest('Only pending items can be approved or returned.');
  res.json(result.recordset[0]);
}));

app.get('/api/admin/payouts', requireAuth, requireRole('Admin'), asyncRoute(async (_req, res) => {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT payout.payout_id, payout.detail_id, payout.amount, payout.status, payout.payout_date,
      tenant.store_name, u.name AS tenant_name, item.item_name, sale.transaction_date
    FROM dbo.tbPayouts payout
    JOIN dbo.tbTenants tenant ON tenant.tenant_id = payout.tenant_id
    JOIN dbo.tbUsers u ON u.user_id = tenant.user_id
    JOIN dbo.tbTransactionDetails detail ON detail.detail_id = payout.detail_id
    JOIN dbo.tbItems item ON item.item_id = detail.item_id
    JOIN dbo.tbSalesTransactions sale ON sale.transaction_id = detail.transaction_id
    ORDER BY CASE payout.status WHEN 'Pending' THEN 0 ELSE 1 END, payout.payout_date DESC`);
  res.json(result.recordset);
}));

app.patch('/api/admin/payouts/:id/complete', requireAuth, requireRole('Admin'), asyncRoute(async (req, res) => {
  const payoutId = integerId(req.params.id, 'Payout ID');
  const pool = await getPool();
  const result = await pool.request()
    .input('payout_id', sql.Int, payoutId)
    .input('admin_user_id', sql.Int, req.user.user_id)
    .execute('dbo.usp_CompletePayout');
  res.json(result.recordset[0]);
}));

app.use('/api', (_req, res) => res.status(404).json({ error: 'API endpoint not found.' }));
app.use((error, _req, res, _next) => {
  if (error.status) return res.status(error.status).json({ error: error.message });
  if (error.number === 2601 || error.number === 2627) return res.status(409).json({ error: 'A record with that value already exists.' });
  if (error.number >= 51000 && error.number <= 51999) return res.status(400).json({ error: error.message });
  console.error(error);
  return res.status(500).json({ error: 'The request could not be completed.' });
});

app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  throw new Error('JWT_SECRET must be configured with at least 32 characters.');
}

app.listen(port, () => console.log(`RackPop running at http://localhost:${port}`));
