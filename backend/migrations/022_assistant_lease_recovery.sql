-- Reservation metadata makes abandoned technical requests refundable exactly once.
-- Old in-flight rows have NULL metadata and cannot be reconstructed reliably.
ALTER TABLE assistant_request_leases ADD COLUMN IF NOT EXISTS session_id UUID;
ALTER TABLE assistant_request_leases ADD COLUMN IF NOT EXISTS profession_id TEXT;
ALTER TABLE assistant_request_leases ADD COLUMN IF NOT EXISTS account_id UUID;
ALTER TABLE assistant_request_leases ADD COLUMN IF NOT EXISTS quota_day DATE;
CREATE INDEX IF NOT EXISTS assistant_request_leases_expiry_idx ON assistant_request_leases(expires_at);
