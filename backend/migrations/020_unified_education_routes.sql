-- SA-04. Preserve previous rows and their IDs for existing PDF links.
-- The unified row is keyed by the session and survives regeneration.
DO $$
DECLARE saved_limit text;
BEGIN
  SELECT conname INTO saved_limit FROM pg_constraint
    WHERE conrelid = 'education_routes'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%cardinality(saved_ids)%';
  IF saved_limit IS NOT NULL THEN
    EXECUTE format('ALTER TABLE education_routes DROP CONSTRAINT %I', saved_limit);
  END IF;
END $$;

WITH legacy_sessions AS (
  SELECT DISTINCT session_id FROM education_routes
  WHERE profession_key <> 'none' OR EXISTS (
    SELECT 1 FROM unnest(saved_ids) AS saved WHERE saved ~* '^prog_[0-9]+$' OR saved <> lower(saved)
  )
), combined AS (
  SELECT session_id,
    ARRAY(SELECT DISTINCT stage FROM education_routes AS r, unnest(r.completed) AS stage
          WHERE r.session_id = s.session_id ORDER BY stage) AS completed,
    ARRAY(SELECT DISTINCT CASE WHEN saved ~* '^prog_[0-9]+$' THEN 'program:' || lower(saved) ELSE lower(saved) END AS item
          FROM education_routes AS r, unnest(r.saved_ids) AS saved
          WHERE r.session_id = s.session_id ORDER BY item) AS saved_ids
  FROM legacy_sessions AS s
)
INSERT INTO education_routes (session_id, profession_key, completed, saved_ids)
SELECT session_id, 'none', completed, saved_ids FROM combined
ON CONFLICT (session_id, profession_key) DO UPDATE
SET completed = EXCLUDED.completed, saved_ids = EXCLUDED.saved_ids,
    version = education_routes.version + 1, updated_at = now();
