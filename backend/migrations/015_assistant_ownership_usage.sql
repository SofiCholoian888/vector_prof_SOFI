-- Preserve account conversations; bind new conversations to a navigator session.
ALTER TABLE assistant_conversations ALTER COLUMN account_id DROP NOT NULL;
ALTER TABLE assistant_conversations ADD COLUMN IF NOT EXISTS session_id UUID REFERENCES sessions(id) ON DELETE CASCADE;
CREATE TABLE IF NOT EXISTS assistant_request_leases (
 owner_key TEXT PRIMARY KEY,
 request_id UUID NOT NULL,
 expires_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS assistant_profession_usage (
 session_id UUID NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
 profession_id TEXT NOT NULL,
 used INTEGER NOT NULL DEFAULT 0 CHECK(used>=0),
 PRIMARY KEY(session_id,profession_id)
);
CREATE TABLE IF NOT EXISTS assistant_daily_usage (
 account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 day DATE NOT NULL DEFAULT CURRENT_DATE,
 used INTEGER NOT NULL DEFAULT 0 CHECK(used>=0),
 PRIMARY KEY(account_id,day)
);
