CREATE TABLE project_assistant.personal_work_state (
  issuer text NOT NULL,
  subject uuid NOT NULL,
  item_key text NOT NULL CHECK (item_key ~ '^[a-f0-9]{64}$'),
  seen_at timestamptz,
  snoozed_until timestamptz,
  revision integer NOT NULL CHECK (revision > 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (issuer, subject, item_key)
);

CREATE TABLE project_assistant.plan_review_requests (
  id uuid PRIMARY KEY,
  plan_id uuid NOT NULL,
  version bigint NOT NULL,
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','decided','withdrawn','superseded')),
  closed_at timestamptz,
  CHECK ((state = 'pending') = (closed_at IS NULL)),
  FOREIGN KEY (plan_id,version) REFERENCES project_assistant.plan_versions(plan_id,version)
);
CREATE UNIQUE INDEX pending_plan_review ON project_assistant.plan_review_requests(plan_id)
  WHERE state='pending';

ALTER TABLE project_assistant.personal_work_state ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_read ON project_assistant.personal_work_state FOR SELECT USING (true);
CREATE POLICY service_insert ON project_assistant.personal_work_state FOR INSERT WITH CHECK (true);
CREATE POLICY service_update ON project_assistant.personal_work_state FOR UPDATE USING (true) WITH CHECK (true);
ALTER TABLE project_assistant.plan_review_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_read ON project_assistant.plan_review_requests FOR SELECT USING (true);
CREATE POLICY service_insert ON project_assistant.plan_review_requests FOR INSERT WITH CHECK (true);
CREATE POLICY service_update ON project_assistant.plan_review_requests FOR UPDATE USING (true) WITH CHECK (true);

CREATE FUNCTION project_assistant.close_plan_review() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME='plans' THEN
    UPDATE project_assistant.plan_review_requests SET state='superseded', closed_at=clock_timestamp()
      WHERE plan_id=NEW.id AND state='pending' AND version<>NEW.current_version;
  ELSE
    UPDATE project_assistant.plan_review_requests SET state='decided', closed_at=clock_timestamp()
      WHERE plan_id=NEW.plan_id AND state='pending';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER supersede_review AFTER UPDATE OF current_version ON project_assistant.plans
  FOR EACH ROW EXECUTE FUNCTION project_assistant.close_plan_review();
CREATE TRIGGER decide_review AFTER INSERT ON project_assistant.plan_work_events
  FOR EACH ROW WHEN (NEW.action->>'kind' IN ('approve','defer','request-changes')
    OR (NEW.action->>'kind'='inspect' AND NOT NEW.action->'checks' @> '[{"passed":false}]'))
  EXECUTE FUNCTION project_assistant.close_plan_review();

ALTER TABLE project_assistant.local_agent_dispatches
  ADD COLUMN waiting_generation bigint NOT NULL DEFAULT 0,
  ADD COLUMN status_since timestamptz;
CREATE INDEX personal_dispatch_status ON project_assistant.local_agent_dispatches(requested_by,status)
  WHERE revoked_at IS NULL;
CREATE FUNCTION project_assistant.dispatch_status_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.status_since := clock_timestamp();
  IF NEW.status IN ('awaiting-input','awaiting-approval','awaiting-confirmation') THEN
    NEW.waiting_generation := OLD.waiting_generation + 1;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER dispatch_status_changed BEFORE UPDATE ON project_assistant.local_agent_dispatches
  FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status OR NEW.active_attempt_id IS DISTINCT FROM OLD.active_attempt_id)
  EXECUTE FUNCTION project_assistant.dispatch_status_changed();

ALTER TABLE project_assistant.execution_runs
  ADD COLUMN first_unverified_at timestamptz,
  ADD COLUMN last_verified_at timestamptz;
UPDATE project_assistant.execution_runs SET
  first_unverified_at = CASE WHEN verdict='unverifiable' THEN clock_timestamp() END,
  last_verified_at = CASE WHEN verdict='live' THEN last_observed END
  WHERE phase IN ('claimed','running');
CREATE FUNCTION project_assistant.track_execution_observation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.verdict='live' THEN
    NEW.last_verified_at := NEW.last_observed;
    NEW.first_unverified_at := NULL;
  ELSIF NEW.verdict='unverifiable' THEN
    NEW.first_unverified_at := COALESCE(OLD.first_unverified_at,
      LEAST(OLD.last_verified_at + interval '30 seconds', clock_timestamp()));
  ELSE
    NEW.first_unverified_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER execution_observation BEFORE UPDATE OF verdict, last_observed ON project_assistant.execution_runs
  FOR EACH ROW EXECUTE FUNCTION project_assistant.track_execution_observation();
