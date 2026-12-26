-- Phase 5: Enable tenant recipe inventory auto-deduction policy and idempotent ledger
ALTER TABLE tenant
    ADD COLUMN IF NOT EXISTS inventory_tracking_enabled BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE tenant
    ADD COLUMN IF NOT EXISTS inventory_deduction_policy VARCHAR(24) NOT NULL DEFAULT 'on_order';

CREATE TABLE IF NOT EXISTS inventory_order_ledger (
    id SERIAL PRIMARY KEY,
    tenant_id INTEGER NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
    order_id INTEGER NOT NULL REFERENCES "order"(id) ON DELETE CASCADE,
    order_item_id INTEGER NOT NULL,
    product_id INTEGER NOT NULL,
    inventory_item_id INTEGER NOT NULL REFERENCES inventory_item(id),
    warehouse_id INTEGER NULL REFERENCES warehouse(id),
    event_type VARCHAR(16) NOT NULL,
    order_item_qty NUMERIC(12, 4) NOT NULL,
    quantity_base NUMERIC(12, 4) NOT NULL,
    notes VARCHAR(255) NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_inventory_order_ledger_tenant_order
    ON inventory_order_ledger (tenant_id, order_id);

CREATE INDEX IF NOT EXISTS ix_inventory_order_ledger_item_ing
    ON inventory_order_ledger (order_item_id, inventory_item_id);
