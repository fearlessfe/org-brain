ALTER TABLE project_assistant.conversations ADD COLUMN is_general boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX conversation_one_general ON project_assistant.conversations(project_id) WHERE is_general;

CREATE FUNCTION project_assistant.create_general_conversation(project uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  conversation uuid := gen_random_uuid();
BEGIN
  INSERT INTO project_assistant.conversations(id, project_id, title, thread_id, resource_id, is_general)
  VALUES (conversation, project, 'General', 'project-assistant:thread:' || conversation,
    'project-assistant:conversation:' || conversation, true)
  ON CONFLICT (project_id) WHERE is_general DO NOTHING;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO project_assistant.conversation_participants(id, conversation_id, project_id, kind, assistant_id)
  VALUES (gen_random_uuid(), conversation, project, 'assistant', 'project-assistant:' || project);
  INSERT INTO project_assistant.conversation_participants(id, conversation_id, project_id, kind, subject)
  SELECT gen_random_uuid(), conversation, project, 'user', subject
  FROM project_assistant.project_members WHERE project_id = project AND status = 'active';
END;
$$;

CREATE FUNCTION project_assistant.initialize_general_conversation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.role = 'owner' THEN
    PERFORM project_assistant.create_general_conversation(NEW.project_id);
  END IF;
  -- Participant rows preserve authorship; project membership remains the access authority.
  INSERT INTO project_assistant.conversation_participants(id, conversation_id, project_id, kind, subject)
  SELECT gen_random_uuid(), id, project_id, 'user', NEW.subject
  FROM project_assistant.conversations WHERE project_id = NEW.project_id AND is_general
  ON CONFLICT (conversation_id, subject) WHERE kind = 'user' DO NOTHING;
  RETURN NEW;
END;
$$;
CREATE TRIGGER project_general_conversation AFTER INSERT OR UPDATE OF status ON project_assistant.project_members
  FOR EACH ROW WHEN (NEW.status = 'active')
  EXECUTE FUNCTION project_assistant.initialize_general_conversation();

SELECT project_assistant.create_general_conversation(id) FROM project_assistant.projects;
