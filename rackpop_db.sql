IF DB_ID(N'RackPopDB') IS NULL
    CREATE DATABASE RackPopDB;
GO
USE RackPopDB;
GO

IF OBJECT_ID(N'dbo.tbUsers', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.tbUsers (
        user_id INT IDENTITY(1,1) PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        email VARCHAR(100) NOT NULL UNIQUE,
        password VARCHAR(255) NOT NULL,
        role VARCHAR(10) NOT NULL CHECK (role IN ('Admin', 'Kasir', 'Tenant')),
        created_at DATETIME NOT NULL CONSTRAINT DF_tbUsers_created_at DEFAULT GETDATE()
    );
END;
GO

IF OBJECT_ID(N'dbo.tbTenants', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.tbTenants (
        tenant_id INT IDENTITY(1,1) PRIMARY KEY,
        user_id INT NOT NULL UNIQUE REFERENCES dbo.tbUsers(user_id),
        store_name VARCHAR(100) NOT NULL,
        bank_name VARCHAR(50) NOT NULL,
        bank_account VARCHAR(50) NOT NULL,
        total_balance DECIMAL(12,2) NOT NULL CONSTRAINT DF_tbTenants_total_balance DEFAULT 0.00
            CHECK (total_balance >= 0)
    );
END;
GO

IF OBJECT_ID(N'dbo.tbRacks', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.tbRacks (
        rack_id INT IDENTITY(1,1) PRIMARY KEY,
        rack_code VARCHAR(20) NOT NULL UNIQUE,
        zone_location VARCHAR(50) NOT NULL,
        monthly_fee DECIMAL(12,2) NOT NULL CHECK (monthly_fee >= 0)
    );
END;
GO

IF OBJECT_ID(N'dbo.tbRackRentals', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.tbRackRentals (
        rental_id INT IDENTITY(1,1) PRIMARY KEY,
        tenant_id INT NOT NULL REFERENCES dbo.tbTenants(tenant_id),
        rack_id INT NOT NULL REFERENCES dbo.tbRacks(rack_id),
        commission_rate DECIMAL(5,2) NOT NULL CONSTRAINT DF_tbRackRentals_commission DEFAULT 10.00
            CHECK (commission_rate >= 0 AND commission_rate <= 100),
        rental_fee DECIMAL(12,2) NOT NULL CHECK (rental_fee >= 0),
        start_date DATE NOT NULL,
        end_date DATE NOT NULL,
        status VARCHAR(10) NOT NULL CONSTRAINT DF_tbRackRentals_status DEFAULT 'Pending'
            CHECK (status IN ('Pending', 'Active', 'Expired', 'Cancelled')),
        CONSTRAINT CK_tbRackRentals_dates CHECK (end_date > start_date)
    );
END;
GO

IF OBJECT_ID(N'dbo.tbGroups', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.tbGroups (
        group_id INT IDENTITY(1,1) PRIMARY KEY,
        group_name VARCHAR(50) NOT NULL UNIQUE
    );
END;
GO

IF OBJECT_ID(N'dbo.tbItems', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.tbItems (
        item_id INT IDENTITY(1,1) PRIMARY KEY,
        rental_id INT NOT NULL REFERENCES dbo.tbRackRentals(rental_id),
        group_id INT NOT NULL REFERENCES dbo.tbGroups(group_id),
        item_name VARCHAR(150) NOT NULL,
        member_name VARCHAR(50) NULL,
        category VARCHAR(20) NOT NULL
            CHECK (category IN ('Photocard', 'Album', 'Merch', 'Accessory', 'Other')),
        condition_grade VARCHAR(20) NOT NULL,
        base_price DECIMAL(12,2) NOT NULL CHECK (base_price >= 0),
        selling_price DECIMAL(12,2) NOT NULL CHECK (selling_price >= 0),
        status VARCHAR(10) NOT NULL CONSTRAINT DF_tbItems_status DEFAULT 'Pending'
            CHECK (status IN ('Pending', 'Available', 'Sold', 'Returned'))
    );
END;
GO

IF OBJECT_ID(N'dbo.tbSalesTransactions', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.tbSalesTransactions (
        transaction_id INT IDENTITY(1,1) PRIMARY KEY,
        cashier_user_id INT NOT NULL REFERENCES dbo.tbUsers(user_id),
        total_amount DECIMAL(12,2) NOT NULL CHECK (total_amount >= 0),
        payment_method VARCHAR(10) NOT NULL
            CHECK (payment_method IN ('Cash', 'QRIS', 'Transfer', 'Debit')),
        transaction_date DATETIME NOT NULL CONSTRAINT DF_tbSalesTransactions_date DEFAULT GETDATE()
    );
END;
GO

IF OBJECT_ID(N'dbo.tbTransactionDetails', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.tbTransactionDetails (
        detail_id INT IDENTITY(1,1) PRIMARY KEY,
        transaction_id INT NOT NULL REFERENCES dbo.tbSalesTransactions(transaction_id),
        item_id INT NOT NULL UNIQUE REFERENCES dbo.tbItems(item_id),
        selling_price DECIMAL(12,2) NOT NULL CHECK (selling_price >= 0),
        store_commission DECIMAL(10,2) NOT NULL CHECK (store_commission >= 0),
        tenant_earning DECIMAL(10,2) NOT NULL CHECK (tenant_earning >= 0),
        CONSTRAINT CK_tbTransactionDetails_split
            CHECK (selling_price = store_commission + tenant_earning)
    );
END;
GO

IF OBJECT_ID(N'dbo.tbPayouts', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.tbPayouts (
        payout_id INT IDENTITY(1,1) PRIMARY KEY,
        tenant_id INT NOT NULL REFERENCES dbo.tbTenants(tenant_id),
        detail_id INT NOT NULL UNIQUE REFERENCES dbo.tbTransactionDetails(detail_id),
        processed_by INT NULL REFERENCES dbo.tbUsers(user_id),
        amount DECIMAL(12,2) NOT NULL CHECK (amount >= 0),
        payout_date DATETIME NOT NULL CONSTRAINT DF_tbPayouts_date DEFAULT GETDATE(),
        status VARCHAR(10) NOT NULL CONSTRAINT DF_tbPayouts_status DEFAULT 'Pending'
            CHECK (status IN ('Pending', 'Completed'))
    );
END;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_tbItems_status_group' AND object_id = OBJECT_ID(N'dbo.tbItems'))
    CREATE INDEX IX_tbItems_status_group ON dbo.tbItems(status, group_id);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_tbRackRentals_tenant_status' AND object_id = OBJECT_ID(N'dbo.tbRackRentals'))
    CREATE INDEX IX_tbRackRentals_tenant_status ON dbo.tbRackRentals(tenant_id, status);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_tbPayouts_tenant_status' AND object_id = OBJECT_ID(N'dbo.tbPayouts'))
    CREATE INDEX IX_tbPayouts_tenant_status ON dbo.tbPayouts(tenant_id, status);
GO

IF TYPE_ID(N'dbo.CheckoutItemType') IS NULL
    EXEC(N'CREATE TYPE dbo.CheckoutItemType AS TABLE (item_id INT NOT NULL PRIMARY KEY)');
GO

CREATE OR ALTER PROCEDURE dbo.usp_Checkout
    @cashier_user_id INT,
    @payment_method VARCHAR(10),
    @items dbo.CheckoutItemType READONLY
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    IF NOT EXISTS (SELECT 1 FROM @items)
        THROW 51000, 'Checkout must contain at least one item.', 1;
    IF @payment_method NOT IN ('Cash', 'QRIS', 'Transfer', 'Debit')
        THROW 51001, 'Unsupported payment method.', 1;
    IF NOT EXISTS (SELECT 1 FROM dbo.tbUsers WHERE user_id = @cashier_user_id AND role = 'Kasir')
        THROW 51002, 'A valid cashier account is required.', 1;

    BEGIN TRY
        BEGIN TRANSACTION;

        IF EXISTS (
            SELECT 1
            FROM @items requested
            LEFT JOIN dbo.tbItems item WITH (UPDLOCK, HOLDLOCK) ON item.item_id = requested.item_id
            LEFT JOIN dbo.tbRackRentals rental ON rental.rental_id = item.rental_id
            WHERE item.item_id IS NULL OR item.status <> 'Available'
               OR rental.status <> 'Active'
               OR rental.start_date > CAST(GETDATE() AS DATE)
               OR rental.end_date < CAST(GETDATE() AS DATE)
        )
            THROW 51003, 'One or more items are unavailable.', 1;

        DECLARE @total DECIMAL(12,2);
        SELECT @total = SUM(item.selling_price)
        FROM @items requested
        JOIN dbo.tbItems item ON item.item_id = requested.item_id;

        INSERT dbo.tbSalesTransactions (cashier_user_id, total_amount, payment_method)
        VALUES (@cashier_user_id, @total, @payment_method);

        DECLARE @transaction_id INT = CONVERT(INT, SCOPE_IDENTITY());

        INSERT dbo.tbTransactionDetails (transaction_id, item_id, selling_price, store_commission, tenant_earning)
        SELECT @transaction_id, item.item_id, item.selling_price,
               commission.store_commission, item.selling_price - commission.store_commission
        FROM @items requested
        JOIN dbo.tbItems item ON item.item_id = requested.item_id
        JOIN dbo.tbRackRentals rental ON rental.rental_id = item.rental_id
        CROSS APPLY (
            SELECT CONVERT(DECIMAL(10,2), ROUND(item.selling_price * rental.commission_rate / 100.0, 2)) AS store_commission
        ) commission;

        UPDATE item
        SET status = 'Sold'
        FROM dbo.tbItems item
        JOIN @items requested ON requested.item_id = item.item_id;

        UPDATE tenant
        SET total_balance = tenant.total_balance + earnings.amount
        FROM dbo.tbTenants tenant
        JOIN (
            SELECT rental.tenant_id, SUM(detail.tenant_earning) AS amount
            FROM dbo.tbTransactionDetails detail
            JOIN dbo.tbItems item ON item.item_id = detail.item_id
            JOIN dbo.tbRackRentals rental ON rental.rental_id = item.rental_id
            WHERE detail.transaction_id = @transaction_id
            GROUP BY rental.tenant_id
        ) earnings ON earnings.tenant_id = tenant.tenant_id;

        COMMIT TRANSACTION;

        SELECT transaction_id, cashier_user_id, total_amount, payment_method, transaction_date
        FROM dbo.tbSalesTransactions WHERE transaction_id = @transaction_id;
        SELECT detail.detail_id, detail.item_id, item.item_name, item.member_name, grp.group_name,
               rack.rack_code, detail.selling_price, detail.store_commission, detail.tenant_earning
        FROM dbo.tbTransactionDetails detail
        JOIN dbo.tbItems item ON item.item_id = detail.item_id
        JOIN dbo.tbGroups grp ON grp.group_id = item.group_id
        JOIN dbo.tbRackRentals rental ON rental.rental_id = item.rental_id
        JOIN dbo.tbRacks rack ON rack.rack_id = rental.rack_id
        WHERE detail.transaction_id = @transaction_id;
    END TRY
    BEGIN CATCH
        IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
END;
GO

CREATE OR ALTER PROCEDURE dbo.usp_RequestPayout
    @tenant_id INT,
    @detail_id INT
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    BEGIN TRY
        BEGIN TRANSACTION;

        DECLARE @amount DECIMAL(12,2), @owner_id INT;
        SELECT @amount = detail.tenant_earning, @owner_id = rental.tenant_id
        FROM dbo.tbTransactionDetails detail
        JOIN dbo.tbItems item ON item.item_id = detail.item_id
        JOIN dbo.tbRackRentals rental ON rental.rental_id = item.rental_id
        WHERE detail.detail_id = @detail_id AND item.status = 'Sold';

        IF @amount IS NULL OR @owner_id <> @tenant_id
            THROW 51010, 'The sold item does not belong to this tenant.', 1;

        IF EXISTS (SELECT 1 FROM dbo.tbPayouts WITH (UPDLOCK, HOLDLOCK) WHERE detail_id = @detail_id)
            THROW 51011, 'A payout has already been requested for this sale.', 1;

        IF NOT EXISTS (
            SELECT 1 FROM dbo.tbTenants WITH (UPDLOCK, HOLDLOCK)
            WHERE tenant_id = @tenant_id
              AND total_balance - COALESCE((SELECT SUM(amount) FROM dbo.tbPayouts WHERE tenant_id = @tenant_id AND status = 'Pending'), 0) >= @amount
        )
            THROW 51012, 'Insufficient available balance for this payout.', 1;

        INSERT dbo.tbPayouts (tenant_id, detail_id, amount)
        VALUES (@tenant_id, @detail_id, @amount);

        SELECT payout_id, tenant_id, detail_id, amount, payout_date, status
        FROM dbo.tbPayouts WHERE payout_id = CONVERT(INT, SCOPE_IDENTITY());
        COMMIT TRANSACTION;
    END TRY
    BEGIN CATCH
        IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
END;
GO

CREATE OR ALTER PROCEDURE dbo.usp_CompletePayout
    @payout_id INT,
    @admin_user_id INT
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    BEGIN TRY
        BEGIN TRANSACTION;

        IF NOT EXISTS (SELECT 1 FROM dbo.tbUsers WHERE user_id = @admin_user_id AND role = 'Admin')
            THROW 51020, 'A valid administrator account is required.', 1;

        DECLARE @tenant_id INT, @amount DECIMAL(12,2), @status VARCHAR(10);
        SELECT @tenant_id = tenant_id, @amount = amount, @status = status
        FROM dbo.tbPayouts WITH (UPDLOCK, HOLDLOCK)
        WHERE payout_id = @payout_id;

        IF @tenant_id IS NULL
            THROW 51021, 'Payout not found.', 1;
        IF @status <> 'Pending'
            THROW 51022, 'Only pending payouts can be completed.', 1;

        UPDATE dbo.tbTenants WITH (UPDLOCK, HOLDLOCK)
        SET total_balance = total_balance - @amount
        WHERE tenant_id = @tenant_id AND total_balance >= @amount;

        IF @@ROWCOUNT = 0
            THROW 51023, 'Tenant balance is insufficient to complete this payout.', 1;

        UPDATE dbo.tbPayouts
        SET status = 'Completed', processed_by = @admin_user_id, payout_date = GETDATE()
        WHERE payout_id = @payout_id;

        SELECT payout_id, tenant_id, detail_id, processed_by, amount, payout_date, status
        FROM dbo.tbPayouts WHERE payout_id = @payout_id;
        COMMIT TRANSACTION;
    END TRY
    BEGIN CATCH
        IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
END;
GO

CREATE OR ALTER PROCEDURE dbo.usp_RequestRackRental
    @tenant_id INT,
    @rack_id INT,
    @start_date DATE,
    @end_date DATE
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    IF @end_date <= @start_date THROW 51030, 'Rental end date must be after start date.', 1;

    BEGIN TRY
        BEGIN TRANSACTION;
        DECLARE @monthly_fee DECIMAL(12,2);
        SELECT @monthly_fee = monthly_fee FROM dbo.tbRacks WITH (UPDLOCK, HOLDLOCK) WHERE rack_id = @rack_id;
        IF @monthly_fee IS NULL THROW 51031, 'Rack not found.', 1;

        IF EXISTS (
            SELECT 1 FROM dbo.tbRackRentals WITH (UPDLOCK, HOLDLOCK)
            WHERE rack_id = @rack_id AND status IN ('Pending', 'Active')
              AND start_date < @end_date AND end_date > @start_date
        )
            THROW 51032, 'Rack is already reserved for part of this period.', 1;

        INSERT dbo.tbRackRentals (tenant_id, rack_id, rental_fee, start_date, end_date)
        VALUES (@tenant_id, @rack_id, @monthly_fee * (DATEDIFF(MONTH, @start_date, @end_date) + 1), @start_date, @end_date);

        SELECT rental_id, tenant_id, rack_id, commission_rate, rental_fee, start_date, end_date, status
        FROM dbo.tbRackRentals WHERE rental_id = CONVERT(INT, SCOPE_IDENTITY());
        COMMIT TRANSACTION;
    END TRY
    BEGIN CATCH
        IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
        THROW;
    END CATCH;
END;
GO

INSERT dbo.tbGroups (group_name)
SELECT seed.group_name FROM (VALUES ('BTS'), ('BLACKPINK'), ('TWICE'), ('SEVENTEEN'), ('NewJeans')) seed(group_name)
WHERE NOT EXISTS (SELECT 1 FROM dbo.tbGroups existing WHERE existing.group_name = seed.group_name);

INSERT dbo.tbRacks (rack_code, zone_location, monthly_fee)
SELECT seed.rack_code, seed.zone_location, seed.monthly_fee
FROM (VALUES ('A-01', 'Zone A', CONVERT(DECIMAL(12,2), 250000)),
             ('A-02', 'Zone A', CONVERT(DECIMAL(12,2), 250000)),
             ('B-01', 'Zone B', CONVERT(DECIMAL(12,2), 200000))) seed(rack_code, zone_location, monthly_fee)
WHERE NOT EXISTS (SELECT 1 FROM dbo.tbRacks existing WHERE existing.rack_code = seed.rack_code);
GO
