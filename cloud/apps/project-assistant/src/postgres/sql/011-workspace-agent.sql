ALTER TABLE project_assistant.conversations ADD COLUMN is_workspace_agent boolean NOT NULL DEFAULT false;
ALTER TABLE project_assistant.conversations ADD CONSTRAINT workspace_agent_resource CHECK
  (NOT is_workspace_agent OR resource_id = 'project-assistant:workspace-agent:' || project_id::text);
CREATE UNIQUE INDEX conversation_one_workspace_agent ON project_assistant.conversations(project_id)
  WHERE is_workspace_agent;

CREATE FUNCTION project_assistant.create_workspace_agent_conversation(project uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  conversation uuid := gen_random_uuid();
BEGIN
  INSERT INTO project_assistant.conversations(id, project_id, title, thread_id, resource_id, is_workspace_agent)
  VALUES (conversation, project, 'Workspace agent', 'project-assistant:thread:' || conversation,
    'project-assistant:workspace-agent:' || project, true)
  ON CONFLICT (project_id) WHERE is_workspace_agent DO NOTHING;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO project_assistant.conversation_participants(id, conversation_id, project_id, kind, assistant_id)
  VALUES (gen_random_uuid(), conversation, project, 'assistant', 'project-assistant:workspace-agent:' || project);
  INSERT INTO project_assistant.conversation_participants(id, conversation_id, project_id, kind, subject)
  SELECT gen_random_uuid(), conversation, project, 'user', subject
  FROM project_assistant.project_members WHERE project_id = project AND status = 'active';
END;
$$;

CREATE FUNCTION project_assistant.initialize_workspace_agent_conversation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.role = 'owner' THEN
    PERFORM project_assistant.create_workspace_agent_conversation(NEW.project_id);
  END IF;
  INSERT INTO project_assistant.conversation_participants(id, conversation_id, project_id, kind, subject)
  SELECT gen_random_uuid(), id, project_id, 'user', NEW.subject
  FROM project_assistant.conversations WHERE project_id = NEW.project_id AND is_workspace_agent
  ON CONFLICT (conversation_id, subject) WHERE kind = 'user' DO NOTHING;
  RETURN NEW;
END;
$$;
CREATE TRIGGER project_workspace_agent AFTER INSERT OR UPDATE OF status ON project_assistant.project_members
  FOR EACH ROW WHEN (NEW.status = 'active')
  EXECUTE FUNCTION project_assistant.initialize_workspace_agent_conversation();

SELECT project_assistant.create_workspace_agent_conversation(id) FROM project_assistant.projects;
