CREATE TABLE project_assistant.project_change_counters (
  project_id uuid PRIMARY KEY REFERENCES project_assistant.projects(id),
  sequence bigint NOT NULL CHECK (sequence BETWEEN 1 AND 9007199254740991)
);

CREATE TABLE project_assistant.project_changes (
  project_id uuid NOT NULL REFERENCES project_assistant.projects(id),
  sequence bigint NOT NULL CHECK (sequence BETWEEN 1 AND 9007199254740991),
  kind text NOT NULL CHECK (kind IN ('project', 'conversation', 'context', 'proposal', 'plan', 'turn')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_at timestamptz,
  PRIMARY KEY (project_id, sequence)
);
CREATE INDEX project_changes_pending ON project_assistant.project_changes(created_at, project_id, sequence)
  WHERE published_at IS NULL;

CREATE FUNCTION project_assistant.protect_project_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.project_id, NEW.sequence, NEW.kind, NEW.created_at)
     IS DISTINCT FROM ROW(OLD.project_id, OLD.sequence, OLD.kind, OLD.created_at) THEN
    RAISE EXCEPTION 'Committed project change is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER project_change_immutable
  BEFORE UPDATE ON project_assistant.project_changes
  FOR EACH ROW EXECUTE FUNCTION project_assistant.protect_project_change();
