-- Add only metadata for the existing unified route; saved IDs and source rows
-- remain authoritative. Existing UUIDs and history are untouched.
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS education_route_progress JSONB NOT NULL DEFAULT '{}'::jsonb;
-- The normal account/session cascade owns the lifetime of this metadata.
