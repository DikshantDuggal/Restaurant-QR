-- Migration: persisted guest assistance and call-waiter requests
-- Lifecycle: NEW -> ACKNOWLEDGED -> IN_PROGRESS -> RESOLVED (or CANCELLED)
-- Date: 2026-12-25

CREATE TABLE IF NOT EXISTS guest_assistance_request (
    id SERIAL PRIMARY KEY,
    tenant_id INTEGER NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
    table_id INTEGER NOT NULL REFERENCES "table"(id) ON DELETE CASCADE,
    order_id INTEGER REFERENCES "order"(id) ON DELETE SET NULL,
    session_id VARCHAR(128),
    category VARCHAR(32) NOT NULL DEFAULT 'call_waiter',
    status VARCHAR(24) NOT NULL DEFAULT 'NEW',
    message VARCHAR(500),
    customer_name VARCHAR(120),
    assigned_waiter_id INTEGER REFERENCES "user"(id) ON DELETE SET NULL,
    acknowledged_by_user_id INTEGER REFERENCES "user"(id) ON DELETE SET NULL,
    resolved_by_user_id INTEGER REFERENCES "user"(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    acknowledged_at TIMESTAMPTZ,
    in_progress_at TIMESTAMPTZ,
    resolved_at TIMESTAMPTZ,
    cancelled_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_guest_assistance_tenant_status
    ON guest_assistance_request (tenant_id, status);

CREATE INDEX IF NOT EXISTS ix_guest_assistance_table_status
    ON guest_assistance_request (table_id, status);

CREATE INDEX IF NOT EXISTS ix_guest_assistance_created_at
    ON guest_assistance_request (created_at);
