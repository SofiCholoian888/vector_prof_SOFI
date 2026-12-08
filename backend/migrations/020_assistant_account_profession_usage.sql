-- Additive, preserves existing session usage and survives new sessions/account re-login.
CREATE TABLE IF NOT EXISTS assistant_account_profession_usage (
 account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 profession_id TEXT NOT NULL,
 used INTEGER NOT NULL DEFAULT 0 CHECK(used>=0),
 PRIMARY KEY(account_id,profession_id)
);
INSERT INTO assistant_account_profession_usage(account_id,profession_id,used)
 SELECT s.account_id,u.profession_id,SUM(u.used)::integer
 FROM assistant_profession_usage u JOIN sessions s ON s.id=u.session_id
 WHERE s.account_id IS NOT NULL GROUP BY s.account_id,u.profession_id
 ON CONFLICT(account_id,profession_id) DO NOTHING;

-- Fence a delayed completion even if the same request_id is retried after lease expiry.
ALTER TABLE assistant_request_leases ADD COLUMN IF NOT EXISTS lease_nonce UUID NOT NULL DEFAULT gen_random_uuid();
