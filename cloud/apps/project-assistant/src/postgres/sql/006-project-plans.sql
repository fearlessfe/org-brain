CREATE TABLE project_assistant.plans (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES project_assistant.projects(id),
  position bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  current_version bigint NOT NULL CHECK (current_version > 0),
  context_version bigint NOT NULL,
  UNIQUE (id, project_id)
);
CREATE TABLE project_assistant.plan_versions (
  plan_id uuid NOT NULL,
  project_id uuid NOT NULL,
  version bigint NOT NULL CHECK (version > 0),
  snapshot_id uuid NOT NULL,
  attempt_id uuid NOT NULL UNIQUE REFERENCES project_assistant.generation_attempts(id),
  payload jsonb NOT NULL,
  PRIMARY KEY (plan_id, version),
  FOREIGN KEY (plan_id, project_id) REFERENCES project_assistant.plans(id, project_id),
  FOREIGN KEY (snapshot_id, project_id) REFERENCES project_assistant.context_snapshots(id, project_id),
  CHECK (payload->>'planId' = plan_id::text),
  CHECK (payload->>'projectId' = project_id::text),
  CHECK ((payload->>'version')::bigint = version),
  CHECK (payload->>'snapshotId' = snapshot_id::text),
  CHECK (payload->>'attemptId' = attempt_id::text)
);
ALTER TABLE project_assistant.plans ADD CONSTRAINT plan_current_version
  FOREIGN KEY (id, current_version) REFERENCES project_assistant.plan_versions(plan_id, version)
  DEFERRABLE INITIALLY DEFERRED;
CREATE TRIGGER plan_version_immutable BEFORE UPDATE OR DELETE ON project_assistant.plan_versions
  FOR EACH ROW EXECUTE FUNCTION project_assistant.protect_context_history();
