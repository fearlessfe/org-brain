-- Keep historical tables and migration checksums; retire only their producers.
DROP TRIGGER workspace_memory_project_changed ON project_assistant.projects;
DROP TRIGGER workspace_memory_member_changed ON project_assistant.project_members;
DROP FUNCTION project_assistant.workspace_memory_project_changed();
DROP FUNCTION project_assistant.workspace_memory_member_changed();
DROP FUNCTION project_assistant.enqueue_workspace_memory(uuid);

CREATE OR REPLACE FUNCTION project_assistant.invalidate_conversation_checkpoint(target uuid) RETURNS void LANGUAGE sql AS $$
  UPDATE project_assistant.conversation_checkpoint_state
  SET epoch=epoch+1,cursor=0,checkpoint_id=NULL,requested=true,urgent=true,
      worker_id=NULL,lease_until=NULL,next_attempt_at=clock_timestamp()
  WHERE conversation_id=target;
$$;

-- Mode changes revoke tickets and derived assets before rebuilding from canonical sources.
UPDATE project_assistant.official_memory_scopes s
SET state='revoking',next_attempt_at=clock_timestamp()
FROM project_assistant.official_memory_workspaces w
WHERE w.project_id=s.project_id AND s.state<>'retired';
UPDATE project_assistant.official_memory_workspaces
SET mode='official',generation=generation+1,updated_at=clock_timestamp();
ALTER TABLE project_assistant.official_memory_workspaces
  ALTER COLUMN mode SET DEFAULT 'official',
  DROP CONSTRAINT official_memory_workspaces_mode_check,
  ADD CONSTRAINT official_memory_workspaces_mode_check CHECK (mode='official');

INSERT INTO project_assistant.official_memory_workspaces(project_id)
SELECT id FROM project_assistant.projects ON CONFLICT DO NOTHING;

CREATE FUNCTION project_assistant.initialize_official_memory() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO project_assistant.official_memory_workspaces(project_id) VALUES(NEW.id);
  RETURN NEW;
END;
$$;
CREATE TRIGGER project_official_memory AFTER INSERT ON project_assistant.projects
  FOR EACH ROW EXECUTE FUNCTION project_assistant.initialize_official_memory();
