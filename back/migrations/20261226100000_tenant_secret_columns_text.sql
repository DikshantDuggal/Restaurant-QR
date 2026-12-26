-- Widen legacy fiscal secret columns so enc:v1: encrypted payloads never truncate (#SEC-004).
ALTER TABLE tenant
    ALTER COLUMN fiscal_aeat_api_secret TYPE TEXT,
    ALTER COLUMN tse_api_secret TYPE TEXT;
