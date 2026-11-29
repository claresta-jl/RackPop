# RackPop

RackPop is a consignment and rent-a-rack POS application built with Node.js, Express, Microsoft SQL Server, and a responsive vanilla-JavaScript interface.

## Requirements

- Node.js 20 or newer
- Microsoft SQL Server 2016 SP1 or newer (the schema uses `CREATE OR ALTER PROCEDURE`)
- SQL Server TCP/IP access enabled for the application

## Setup

1. Run [`rackpop_db.sql`](./rackpop_db.sql) in SQL Server Management Studio or `sqlcmd`. It creates `RackPopDB`, its tables and procedures, and starter racks/groups. The script is safe to rerun for an existing RackPop database; it does not overwrite existing data.
2. Copy `.env.example` to `.env` and set the SQL Server connection values and a random `JWT_SECRET` of at least 32 characters. For a local SQL Server instance, set `DB_SERVER` to the machine/instance host and configure `DB_PORT` as appropriate.
3. Install dependencies and create a staff login:

   ```powershell
   npm install
   npm run create-user -- "RackPop Admin" admin@example.com Admin "use-a-long-unique-password"
   npm run create-user -- "Front Counter" cashier@example.com Kasir "use-another-long-password"
   ```

4. Start the server with `npm start`, then open `http://localhost:3000`. For development with Node's file watcher, use `npm run dev`.

Tenants create their own account from the sign-in page. Staff accounts are provisioned locally using the `create-user` command; tenant registration is the only public account-creation path.

## Core workflows

- **Admin:** review and approve rack rentals and submitted items, add racks/groups, and complete pending payouts.
- **Tenant:** request an available rack, submit items to an active rental, review sales/commission earnings, and request a payout for each sold item.
- **Kasir:** search available stock, build a multi-item checkout, choose a payment method, and print the resulting receipt.
- The checkout stored procedure validates item availability under locks, calculates the commission split from the rental, records the sale, marks items sold, and credits tenant balances in one transaction.
- Payout procedures reserve available balance against pending requests, enforce one payout per sale detail, and deduct the balance only when an administrator completes the payout.

The application expects the schema and stored procedures to be installed before it starts processing requests. Never expose the SQL Server port publicly; use a private network and TLS for production deployments, and use a strong unique JWT secret.
