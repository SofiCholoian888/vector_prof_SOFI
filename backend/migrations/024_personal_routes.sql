CREATE TABLE personal_routes (
  session_id UUID PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE
);

-- Keep the existing route UUIDs and the per-profession context used by older
-- clients. A source may only contribute to the plan belonging to its session.
ALTER TABLE education_routes ADD CONSTRAINT education_routes_session_origin UNIQUE (session_id, id);

CREATE FUNCTION personal_route_item_key(saved_id TEXT) RETURNS TEXT
LANGUAGE SQL IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT CASE
    WHEN lower(saved_id) ~ '^prog_[0-9]{3,4}$' THEN 'program:' || lower(saved_id)
    WHEN lower(saved_id) LIKE 'program:%' THEN lower(saved_id)
    WHEN lower(saved_id) ~ '^trial_[0-9]{3,4}$' THEN 'trial:' || lower(saved_id)
    WHEN left(lower(saved_id), 5) = 'step_' THEN 'step:' || lower(saved_id)
    ELSE 'unknown:' || lower(saved_id)
  END
$$;

CREATE TABLE personal_route_selections (
  session_id UUID NOT NULL REFERENCES personal_routes(session_id) ON DELETE CASCADE,
  source_route_id UUID NOT NULL,
  saved_id TEXT NOT NULL,
  item_key TEXT GENERATED ALWAYS AS (personal_route_item_key(saved_id)) STORED,
  position INTEGER NOT NULL CHECK (position > 0),
  PRIMARY KEY (source_route_id, saved_id),
  FOREIGN KEY (session_id, source_route_id) REFERENCES education_routes(session_id, id) ON DELETE CASCADE
);
CREATE INDEX personal_route_selections_item ON personal_route_selections (session_id, item_key);

INSERT INTO personal_routes (session_id)
SELECT DISTINCT session_id FROM education_routes;

INSERT INTO personal_route_selections (session_id, source_route_id, saved_id, position)
SELECT route.session_id, route.id, entry.saved_id, MIN(entry.position)::integer
FROM education_routes route
CROSS JOIN LATERAL unnest(route.saved_ids) WITH ORDINALITY AS entry(saved_id, position)
WHERE entry.saved_id IS NOT NULL
GROUP BY route.session_id, route.id, entry.saved_id;

-- Both the existing contextual save API and unified removal update the plan
-- inside the same transaction. The old application can still write after rollback.
CREATE FUNCTION sync_personal_route_selections() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.saved_ids IS NOT DISTINCT FROM OLD.saved_ids THEN
    RETURN NEW;
  END IF;

  INSERT INTO personal_routes (session_id) VALUES (NEW.session_id) ON CONFLICT DO NOTHING;
  DELETE FROM personal_route_selections WHERE source_route_id = NEW.id;

  INSERT INTO personal_route_selections (session_id, source_route_id, saved_id, position)
  SELECT NEW.session_id, NEW.id, entry.saved_id, MIN(entry.position)::integer
  FROM unnest(NEW.saved_ids) WITH ORDINALITY AS entry(saved_id, position)
  WHERE entry.saved_id IS NOT NULL
  GROUP BY entry.saved_id;
  RETURN NEW;
END
$$;

CREATE TRIGGER education_routes_sync_personal_route
AFTER INSERT OR UPDATE OF saved_ids ON education_routes
FOR EACH ROW EXECUTE FUNCTION sync_personal_route_selections();
