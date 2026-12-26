-- Phase 6: Optional India UPI (manual QR) and Razorpay configuration + webhook idempotency
ALTER TABLE tenant
    ADD COLUMN IF NOT EXISTS upi_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE tenant
    ADD COLUMN IF NOT EXISTS upi_vpa VARCHAR(120) NULL;
ALTER TABLE tenant
    ADD COLUMN IF NOT EXISTS upi_payee_name VARCHAR(120) NULL;
ALTER TABLE tenant
    ADD COLUMN IF NOT EXISTS razorpay_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE tenant
    ADD COLUMN IF NOT EXISTS razorpay_key_id VARCHAR(120) NULL;
ALTER TABLE tenant
    ADD COLUMN IF NOT EXISTS razorpay_key_secret_encrypted TEXT NULL;
ALTER TABLE tenant
    ADD COLUMN IF NOT EXISTS razorpay_webhook_secret_encrypted TEXT NULL;

ALTER TABLE "order"
    ADD COLUMN IF NOT EXISTS upi_reference VARCHAR(120) NULL;
ALTER TABLE "order"
    ADD COLUMN IF NOT EXISTS upi_status VARCHAR(32) NULL;
ALTER TABLE "order"
    ADD COLUMN IF NOT EXISTS razorpay_order_id VARCHAR(120) NULL;
ALTER TABLE "order"
    ADD COLUMN IF NOT EXISTS razorpay_payment_id VARCHAR(120) NULL;

ALTER TABLE order_payment
    ADD COLUMN IF NOT EXISTS external_reference VARCHAR(160) NULL;

CREATE TABLE IF NOT EXISTS payment_webhook_event (
    id SERIAL PRIMARY KEY,
    tenant_id INTEGER NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
    provider VARCHAR(32) NOT NULL,
    event_id VARCHAR(160) NOT NULL,
    order_id INTEGER NULL REFERENCES "order"(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_payment_webhook_provider_event UNIQUE (provider, event_id)
);

CREATE INDEX IF NOT EXISTS ix_payment_webhook_event_tenant
    ON payment_webhook_event (tenant_id, provider);
