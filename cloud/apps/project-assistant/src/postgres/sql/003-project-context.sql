CREATE TABLE project_assistant.context_versions (
  project_id uuid NOT NULL REFERENCES project_assistant.projects(id),
  version bigint NOT NULL CHECK (version BETWEEN 0 AND 9007199254740991),
  payload jsonb NOT NULL,
  PRIMARY KEY (project_id, version),
  CHECK (payload->>'projectId' = project_id::text),
  CHECK ((payload->>'version')::bigint = version),
  CHECK (jsonb_typeof(payload->'entries') = 'array')
);

CREATE FUNCTION project_assistant.initialize_project_context() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO project_assistant.context_versions(project_id, version, payload)
  VALUES (NEW.id, 0, jsonb_build_object(
    'projectId', NEW.id, 'version', 0, 'entries', '[]'::jsonb,
    'actor', NEW.owner_subject, 'createdAt', to_char(NEW.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'change', jsonb_build_object('kind', 'initial')));
  RETURN NEW;
END;
$$;
CREATE TRIGGER project_initial_context AFTER INSERT ON project_assistant.projects
  FOR EACH ROW EXECUTE FUNCTION project_assistant.initialize_project_context();
INSERT INTO project_assistant.context_versions(project_id, version, payload)
SELECT id, 0, jsonb_build_object(
  'projectId', id, 'version', 0, 'entries', '[]'::jsonb,
  'actor', owner_subject, 'createdAt', to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
  'change', jsonb_build_object('kind', 'initial'))
FROM project_assistant.projects;
ALTER TABLE project_assistant.projects ADD CONSTRAINT project_current_context
  FOREIGN KEY (id, context_version) REFERENCES project_assistant.context_versions(project_id, version)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE project_assistant.context_sync_outbox (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  context_version bigint NOT NULL CHECK (context_version > 0),
  subject uuid NOT NULL,
  invalidated_before_version bigint NOT NULL CHECK (invalidated_before_version = context_version),
  removed_entry_ids uuid[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (project_id, context_version),
  FOREIGN KEY (project_id, context_version) REFERENCES project_assistant.context_versions(project_id, version),
  FOREIGN KEY (project_id, subject) REFERENCES project_assistant.project_members(project_id, subject)
);

CREATE TABLE project_assistant.context_snapshots (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  subject uuid NOT NULL,
  attempt_id uuid NOT NULL UNIQUE REFERENCES project_assistant.generation_attempts(id),
  context_version bigint NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, project_id),
  FOREIGN KEY (project_id, context_version) REFERENCES project_assistant.context_versions(project_id, version),
  FOREIGN KEY (project_id, subject) REFERENCES project_assistant.project_members(project_id, subject),
  CHECK (payload->>'id' = id::text),
  CHECK (payload->>'projectId' = project_id::text),
  CHECK (payload->>'subject' = subject::text),
  CHECK (payload->>'attemptId' = attempt_id::text),
  CHECK ((payload->'context'->>'version')::bigint = context_version)
);
CREATE INDEX context_snapshots_project_version ON project_assistant.context_snapshots(project_id, context_version);

CREATE FUNCTION project_assistant.protect_context_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Committed context history is immutable' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER context_version_immutable BEFORE UPDATE OR DELETE ON project_assistant.context_versions
  FOR EACH ROW EXECUTE FUNCTION project_assistant.protect_context_history();
CREATE TRIGGER context_snapshot_immutable BEFORE UPDATE OR DELETE ON project_assistant.context_snapshots
  FOR EACH ROW EXECUTE FUNCTION project_assistant.protect_context_history();
