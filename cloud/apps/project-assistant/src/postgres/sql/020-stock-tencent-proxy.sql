-- Stock Proxy owns capture, extraction and memory lifetime.
DROP TRIGGER IF EXISTS project_official_memory ON project_assistant.projects;
DROP FUNCTION IF EXISTS project_assistant.initialize_official_memory();
DROP TRIGGER IF EXISTS official_memory_project_changed ON project_assistant.projects;
DROP TRIGGER IF EXISTS official_memory_member_changed ON project_assistant.project_members;
DROP TRIGGER IF EXISTS official_memory_room_changed ON project_assistant.conversation_participants;
DROP TRIGGER IF EXISTS official_memory_repository_changed ON project_assistant.official_memory_repositories;
DROP TRIGGER IF EXISTS official_memory_document_changed ON project_assistant.official_memory_documents;
DROP TRIGGER IF EXISTS official_memory_message_withdrawn ON project_assistant.withdrawn_messages;
DROP TRIGGER IF EXISTS official_memory_event_invalidated ON project_assistant.conversation_completion_events;

CREATE TABLE project_assistant.tencent_proxy_users (
  subject uuid PRIMARY KEY,
  user_id text NOT NULL UNIQUE,
  encrypted_key jsonb NOT NULL
);
CREATE TABLE project_assistant.tencent_proxy_workspaces (
  project_id uuid PRIMARY KEY REFERENCES project_assistant.projects(id),
  team_id text NOT NULL,
  agent_id text NOT NULL
);
CREATE TABLE project_assistant.tencent_proxy_tasks (
  conversation_id uuid PRIMARY KEY REFERENCES project_assistant.conversations(id),
  task_id text NOT NULL
);
DO $$ DECLARE relation text; BEGIN
  FOREACH relation IN ARRAY ARRAY['tencent_proxy_users','tencent_proxy_workspaces','tencent_proxy_tasks'] LOOP
    EXECUTE format('REVOKE ALL ON project_assistant.%I FROM PUBLIC',relation);
    EXECUTE format('ALTER TABLE project_assistant.%I ENABLE ROW LEVEL SECURITY',relation);
    EXECUTE format('CREATE POLICY service_read ON project_assistant.%I FOR SELECT USING(true)',relation);
    EXECUTE format('CREATE POLICY service_append ON project_assistant.%I FOR INSERT WITH CHECK(true)',relation);
    EXECUTE format('CREATE POLICY service_update ON project_assistant.%I FOR UPDATE USING(true) WITH CHECK(true)',relation);
  END LOOP;
END $$;
