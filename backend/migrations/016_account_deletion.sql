-- Owned navigator sessions follow the account.
-- Anonymous sessions keep a null account_id and are not deleted.
-- Migration 012 stays as it was applied historically. This file only
-- replaces ON DELETE SET NULL so a direct account delete cannot leave
-- the personal profile attached to an anonymous session.
-- Coordinate first deployment with the release owner and backup verification.

DO $$
DECLARE
  fk_name text;
BEGIN
  SELECT con.conname INTO fk_name
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
  JOIN pg_attribute att ON att.attrelid = rel.oid AND att.attnum = ANY (con.conkey)
  WHERE nsp.nspname = current_schema()
    AND rel.relname = 'sessions'
    AND att.attname = 'account_id'
    AND con.contype = 'f'
  LIMIT 1;

  IF fk_name IS NOT NULL AND fk_name <> 'sessions_account_id_fkey' THEN
    EXECUTE format('ALTER TABLE sessions DROP CONSTRAINT %I', fk_name);
  END IF;
END $$;

ALTER TABLE sessions DROP CONSTRAINT IF EXISTS sessions_account_id_fkey;

ALTER TABLE sessions
  ADD CONSTRAINT sessions_account_id_fkey
  FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;
