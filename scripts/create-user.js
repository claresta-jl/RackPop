require('dotenv').config();
const bcrypt = require('bcryptjs');
const { getPool, sql } = require('../src/db');

async function main() {
  const [name, email, role, ...passwordParts] = process.argv.slice(2);
  const password = passwordParts.join(' ');
  if (!name || !email || !['Admin', 'Kasir'].includes(role) || password.length < 10) {
    throw new Error('Usage: npm run create-user -- "Name" email@example.com Admin|Kasir "password (10+ chars)"');
  }

  const pool = await getPool();
  const hash = await bcrypt.hash(password, 12);
  await pool.request()
    .input('name', sql.VarChar(100), name)
    .input('email', sql.VarChar(100), email)
    .input('password', sql.VarChar(255), hash)
    .input('role', sql.VarChar(10), role)
    .query('INSERT dbo.tbUsers (name, email, password, role) VALUES (@name, @email, @password, @role)');
  console.log(`${role} user ${email} created.`);
  await pool.close();
}

main().catch((error) => {
  console.error(error.message || error);
  process.exitCode = 1;
});
