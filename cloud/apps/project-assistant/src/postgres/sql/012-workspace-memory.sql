CREATE TABLE project_assistant.workspace_memory_sync (
  project_id uuid PRIMARY KEY REFERENCES project_assistant.projects(id),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9007199254740991),
  acknowledged_revision bigint NOT NULL DEFAULT 0 CHECK (acknowledged_revision BETWEEN 0 AND revision),
  attempts bigint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 9007199254740991),
  failure_reason text CHECK (failure_reason IN ('unavailable', 'invalid-state')),
  checked_at timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT '-infinity'
);
CREATE INDEX workspace_memory_sync_due ON project_assistant.workspace_memory_sync(next_attempt_at, project_id);

CREATE FUNCTION project_assistant.enqueue_workspace_memory(project uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO project_assistant.workspace_memory_sync(project_id) VALUES (project)
  ON CONFLICT (project_id) DO UPDATE SET
    revision = workspace_memory_sync.revision + 1,
    next_attempt_at = '-infinity', failure_reason = NULL;
END;
$$;

CREATE FUNCTION project_assistant.workspace_memory_project_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR ROW(NEW.name, NEW.description, NEW.status, NEW.owner_subject)
     IS DISTINCT FROM ROW(OLD.name, OLD.description, OLD.status, OLD.owner_subject) THEN
    PERFORM project_assistant.enqueue_workspace_memory(NEW.id);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER workspace_memory_project_changed
  AFTER INSERT OR UPDATE OF name, description, status, owner_subject ON project_assistant.projects
  FOR EACH ROW EXECUTE FUNCTION project_assistant.workspace_memory_project_changed();

CREATE FUNCTION project_assistant.workspace_memory_member_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM project_assistant.enqueue_workspace_memory(OLD.project_id);
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' OR NEW IS DISTINCT FROM OLD THEN
    PERFORM project_assistant.enqueue_workspace_memory(NEW.project_id);
    IF TG_OP = 'UPDATE' AND OLD.project_id IS DISTINCT FROM NEW.project_id THEN
      PERFORM project_assistant.enqueue_workspace_memory(OLD.project_id);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER workspace_memory_member_changed
  AFTER INSERT OR UPDATE OR DELETE ON project_assistant.project_members
  FOR EACH ROW EXECUTE FUNCTION project_assistant.workspace_memory_member_changed();

INSERT INTO project_assistant.workspace_memory_sync(project_id)
  SELECT id FROM project_assistant.projects;
