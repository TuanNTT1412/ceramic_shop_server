BEGIN;

-- Keep the original label and data for historical PAYOS orders.
ALTER TYPE "PaymentMethod" ADD VALUE 'VNPAY';

CREATE TYPE "PaymentProvider" AS ENUM ('VNPAY');
CREATE TYPE "PaymentTransactionStatus" AS ENUM (
    'PENDING_CONFIRMATION', 'SUCCEEDED', 'FAILED', 'CANCELED', 'EXPIRED'
);

ALTER TABLE "Order"
    ADD COLUMN "paidAt" TIMESTAMP(3),
    ADD COLUMN "paymentExpiresAt" TIMESTAMP(3),
    -- Compare as text so the new enum label can be referenced before this transaction commits.
    ADD CONSTRAINT "Order_vnpay_deadline_check" CHECK (
        ("paymentMethod"::text = 'VNPAY'
            AND "paymentExpiresAt" IS NOT NULL
            AND "paymentExpiresAt" = "createdAt" + INTERVAL '30 minutes')
        OR ("paymentMethod"::text <> 'VNPAY' AND "paymentExpiresAt" IS NULL)
    ),
    ADD CONSTRAINT "Order_vnpay_payment_state_check" CHECK (
        "paymentMethod"::text <> 'VNPAY'
        OR ("paymentStatus" = 'UNPAID' AND "paidAt" IS NULL)
        OR ("paymentStatus" = 'PAID' AND "paidAt" IS NOT NULL AND "orderStatus" <> 'CANCELED')
    );

CREATE TABLE "PaymentTransaction" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "provider" "PaymentProvider" NOT NULL,
    "reference" VARCHAR(100) NOT NULL,
    "amount" INTEGER NOT NULL,
    "status" "PaymentTransactionStatus" NOT NULL DEFAULT 'PENDING_CONFIRMATION',
    "providerTransactionId" VARCHAR(15),
    "providerResponseCode" VARCHAR(2),
    "providerTransactionStatus" VARCHAR(2),
    "bankCode" VARCHAR(20),
    "providerPaidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PaymentTransaction_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PaymentTransaction_orderId_fkey" FOREIGN KEY ("orderId")
        REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "PaymentTransaction_amount_check" CHECK ("amount" > 0),
    CONSTRAINT "PaymentTransaction_reference_check" CHECK ("reference" ~ '^[A-Za-z0-9]{1,100}$'),
    CONSTRAINT "PaymentTransaction_expiry_check" CHECK ("expiresAt" > "createdAt")
);

CREATE UNIQUE INDEX "PaymentTransaction_reference_key" ON "PaymentTransaction"("reference");
CREATE UNIQUE INDEX "PaymentTransaction_provider_transaction_key"
    ON "PaymentTransaction"("provider", "providerTransactionId");
CREATE INDEX "PaymentTransaction_order_history_idx" ON "PaymentTransaction"("orderId", "createdAt");
CREATE INDEX "PaymentTransaction_status_expiry_idx" ON "PaymentTransaction"("status", "expiresAt");
CREATE INDEX "Order_payment_expiry_idx" ON "Order"("paymentMethod", "paymentStatus", "paymentExpiresAt");

COMMIT;
