CREATE TABLE personal_route_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  anonymous_session_id UUID UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
  progress JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(progress) = 'object'),
  CHECK (num_nonnulls(account_id, anonymous_session_id) = 1)
);

INSERT INTO personal_route_plans (anonymous_session_id, progress)
SELECT id, education_route_progress FROM sessions WHERE account_id IS NULL;

WITH newest AS (
  SELECT DISTINCT ON (s.account_id, item.key) s.account_id, item.key, item.value
  FROM sessions s CROSS JOIN LATERAL jsonb_each(s.education_route_progress) item
  WHERE s.account_id IS NOT NULL
  ORDER BY s.account_id, item.key, item.value ->> 'updatedAt' DESC NULLS LAST, s.id
), progress AS (
  SELECT account_id, jsonb_object_agg(key, value) AS items FROM newest GROUP BY account_id
)
INSERT INTO personal_route_plans (account_id, progress)
SELECT owners.account_id, COALESCE(progress.items, '{}'::jsonb)
FROM (SELECT DISTINCT account_id FROM sessions WHERE account_id IS NOT NULL) owners
LEFT JOIN progress USING (account_id);

ALTER TABLE personal_routes ADD COLUMN plan_id UUID REFERENCES personal_route_plans(id) ON DELETE CASCADE;

INSERT INTO personal_routes (session_id, plan_id)
SELECT s.id, COALESCE(account_plan.id, anonymous_plan.id)
FROM sessions s
LEFT JOIN personal_route_plans account_plan ON account_plan.account_id = s.account_id
LEFT JOIN personal_route_plans anonymous_plan ON anonymous_plan.anonymous_session_id = s.id
ON CONFLICT (session_id) DO UPDATE SET plan_id = EXCLUDED.plan_id;

ALTER TABLE personal_routes ALTER COLUMN plan_id SET NOT NULL;
CREATE INDEX personal_routes_plan_idx ON personal_routes (plan_id, session_id);

-- A newer explicit status wins when an anonymous session joins an account.
-- On equal timestamps, keep the status already in the account's plan.
CREATE FUNCTION merge_personal_plan_progress(current_progress JSONB, incoming_progress JSONB)
RETURNS JSONB LANGUAGE SQL IMMUTABLE STRICT AS $$
  SELECT current_progress || COALESCE(jsonb_object_agg(item.key, item.value), '{}'::jsonb)
  FROM jsonb_each(incoming_progress) item
  WHERE NOT current_progress ? item.key
    OR COALESCE(item.value ->> 'updatedAt', '') > COALESCE(current_progress -> item.key ->> 'updatedAt', '')
$$;

CREATE FUNCTION sync_personal_route_owner() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  next_plan UUID;
  previous_anonymous_plan UUID;
  incoming_progress JSONB := NEW.education_route_progress;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.account_id IS NOT DISTINCT FROM OLD.account_id THEN RETURN NEW; END IF;
    SELECT id, progress INTO previous_anonymous_plan, incoming_progress
    FROM personal_route_plans WHERE anonymous_session_id = NEW.id FOR UPDATE;
  END IF;

  IF NEW.account_id IS NULL THEN
    INSERT INTO personal_route_plans (anonymous_session_id, progress)
    VALUES (NEW.id, NEW.education_route_progress) RETURNING id INTO next_plan;
  ELSE
    INSERT INTO personal_route_plans (account_id, progress)
    VALUES (NEW.account_id, COALESCE(incoming_progress, '{}'::jsonb))
    ON CONFLICT (account_id) DO UPDATE
    SET progress = merge_personal_plan_progress(personal_route_plans.progress, EXCLUDED.progress)
    RETURNING id INTO next_plan;
  END IF;

  INSERT INTO personal_routes (session_id, plan_id) VALUES (NEW.id, next_plan)
  ON CONFLICT (session_id) DO UPDATE SET plan_id = EXCLUDED.plan_id;

  DELETE FROM personal_route_plans WHERE id = previous_anonymous_plan;
  RETURN NEW;
END
$$;

CREATE TRIGGER sessions_sync_personal_route_owner
AFTER INSERT OR UPDATE OF account_id ON sessions
FOR EACH ROW EXECUTE FUNCTION sync_personal_route_owner();

CREATE OR REPLACE FUNCTION sync_personal_route_selections() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.saved_ids IS NOT DISTINCT FROM OLD.saved_ids THEN
    RETURN NEW;
  END IF;

  DELETE FROM personal_route_selections WHERE source_route_id = NEW.id;
  INSERT INTO personal_route_selections (session_id, source_route_id, saved_id, position)
  SELECT NEW.session_id, NEW.id, entry.saved_id, MIN(entry.position)::integer
  FROM unnest(NEW.saved_ids) WITH ORDINALITY AS entry(saved_id, position)
  WHERE entry.saved_id IS NOT NULL
  GROUP BY entry.saved_id;
  RETURN NEW;
END
$$;

-- Keep status changes made by the preceding application version during rollout.
-- A legacy deletion can clear progress only after the last contextual save is gone.
CREATE FUNCTION sync_legacy_personal_route_progress() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  plan UUID;
  changed JSONB;
  removed TEXT[];
BEGIN
  SELECT plan_id INTO plan FROM personal_routes WHERE session_id = NEW.id;
  SELECT COALESCE(jsonb_object_agg(item.key, item.value), '{}'::jsonb) INTO changed
  FROM jsonb_each(NEW.education_route_progress) item
  WHERE item.value IS DISTINCT FROM OLD.education_route_progress -> item.key;

  SELECT COALESCE(array_agg(item.key), ARRAY[]::text[]) INTO removed
  FROM jsonb_object_keys(OLD.education_route_progress) AS item(key)
  WHERE NOT NEW.education_route_progress ? item.key AND NOT EXISTS (
    SELECT 1 FROM personal_routes member
    JOIN personal_route_selections selection ON selection.session_id = member.session_id
    WHERE member.plan_id = plan AND selection.item_key = item.key
  );

  UPDATE personal_route_plans p
  SET progress = (p.progress - removed) || changed
  WHERE p.id = plan AND p.progress IS DISTINCT FROM (p.progress - removed) || changed;
  RETURN NEW;
END
$$;

CREATE TRIGGER sessions_sync_legacy_personal_route_progress
AFTER UPDATE OF education_route_progress ON sessions
FOR EACH ROW WHEN (OLD.education_route_progress IS DISTINCT FROM NEW.education_route_progress)
EXECUTE FUNCTION sync_legacy_personal_route_progress();
