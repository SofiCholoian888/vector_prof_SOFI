ALTER TABLE bvb_imports
  ADD COLUMN IF NOT EXISTS extraction_error TEXT,
  ADD COLUMN IF NOT EXISTS analysis_request_id UUID,
  ADD COLUMN IF NOT EXISTS analysis_retry_key UUID,
  ADD COLUMN IF NOT EXISTS analysis_retries SMALLINT NOT NULL DEFAULT 0 CHECK (analysis_retries BETWEEN 0 AND 2);

CREATE TABLE IF NOT EXISTS bvb_import_sources (
  import_id UUID PRIMARY KEY REFERENCES bvb_imports(id) ON DELETE CASCADE,
  pdf BYTEA NOT NULL CHECK (octet_length(pdf) BETWEEN 1 AND 10485760),
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  retries SMALLINT NOT NULL DEFAULT 0 CHECK (retries BETWEEN 0 AND 2),
  retry_key UUID,
  queued BOOLEAN NOT NULL DEFAULT false,
  lease_token UUID,
  lease_until TIMESTAMPTZ,
  CHECK ((lease_token IS NULL) = (lease_until IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_bvb_import_sources_uploaded ON bvb_import_sources(uploaded_at);
