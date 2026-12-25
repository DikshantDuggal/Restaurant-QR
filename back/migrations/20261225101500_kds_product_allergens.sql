-- Migration: add optional allergens column to product and tenantproduct for KDS safety badges
-- Date: 2026-12-25

ALTER TABLE product
    ADD COLUMN IF NOT EXISTS allergens VARCHAR(300);

ALTER TABLE tenantproduct
    ADD COLUMN IF NOT EXISTS allergens VARCHAR(300);
