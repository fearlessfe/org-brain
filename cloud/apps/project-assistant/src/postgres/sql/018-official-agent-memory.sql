CREATE TABLE project_assistant.official_memory_workspaces (
  project_id uuid PRIMARY KEY REFERENCES project_assistant.projects(id),
  mode text NOT NULL DEFAULT 'legacy' CHECK (mode IN ('legacy','backfill','official')),
  generation bigint NOT NULL DEFAULT 1 CHECK (generation BETWEEN 1 AND 9007199254740991),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE project_assistant.official_memory_repositories (
  project_id uuid PRIMARY KEY REFERENCES project_assistant.projects(id),
  repository_url text NOT NULL CHECK (repository_url ~ '^https://[^/@]+/'),
  revision text NOT NULL CHECK (revision ~ '^[a-f0-9]{40}$')
);
CREATE TABLE project_assistant.official_memory_documents (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES project_assistant.projects(id),
  conversation_id uuid,
  version bigint NOT NULL CHECK (version BETWEEN 1 AND 9007199254740991),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  markdown text NOT NULL CHECK (length(markdown) BETWEEN 1 AND 128000),
  revoked boolean NOT NULL DEFAULT false,
  FOREIGN KEY(conversation_id,project_id) REFERENCES project_assistant.conversations(id,project_id)
);
CREATE TABLE project_assistant.official_memory_scopes (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES project_assistant.projects(id),
  conversation_id uuid NOT NULL,
  generation bigint NOT NULL,
  context_version bigint NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','ready','revoking','retired')),
  team_id text,
  agent_id text,
  task_id text,
  owner_user_id text,
  cursor bigint NOT NULL DEFAULT 0 CHECK (cursor >= 0),
  manifest jsonb NOT NULL DEFAULT '{}',
  failure text,
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (conversation_id,project_id) REFERENCES project_assistant.conversations(id,project_id),
  FOREIGN KEY (project_id,context_version) REFERENCES project_assistant.context_versions(project_id,version),
  UNIQUE(conversation_id,generation),
  CHECK (state<>'ready' OR (team_id IS NOT NULL AND agent_id IS NOT NULL AND task_id IS NOT NULL AND owner_user_id IS NOT NULL))
);
CREATE INDEX official_memory_due ON project_assistant.official_memory_scopes(next_attempt_at) WHERE state<>'retired';
CREATE TABLE project_assistant.official_memory_assets (
  id uuid PRIMARY KEY,
  scope_id uuid NOT NULL REFERENCES project_assistant.official_memory_scopes(id),
  kind text NOT NULL CHECK (kind IN ('chat-memory','skill','wiki','codegraph')),
  source_key text NOT NULL,
  remote_id text NOT NULL,
  state text NOT NULL CHECK (state IN ('building','ready','retired')),
  manifest jsonb NOT NULL,
  UNIQUE(scope_id,kind,source_key)
);
CREATE TABLE project_assistant.official_memory_writebacks (
  scope_id uuid NOT NULL REFERENCES project_assistant.official_memory_scopes(id),
  event_id bigint NOT NULL REFERENCES project_assistant.conversation_completion_events(id),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  l0_applied boolean NOT NULL DEFAULT false,
  skill_state text NOT NULL DEFAULT 'pending' CHECK (skill_state IN ('pending','sending','applied','uncertain')),
  receipt jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY(scope_id,event_id)
);
CREATE TABLE project_assistant.official_memory_legacy_mappings (
  scope_id uuid NOT NULL REFERENCES project_assistant.official_memory_scopes(id),
  legacy_binding_id uuid NOT NULL REFERENCES project_assistant.memory_bindings(id),
  validated boolean NOT NULL,
  mapping jsonb NOT NULL,
  PRIMARY KEY(scope_id,legacy_binding_id)
);
CREATE TABLE project_assistant.official_memory_users (
  subject uuid PRIMARY KEY,
  user_id text NOT NULL UNIQUE,
  external_id text NOT NULL UNIQUE
);
CREATE TABLE project_assistant.official_memory_tickets (
  id uuid PRIMARY KEY,
  scope_id uuid NOT NULL REFERENCES project_assistant.official_memory_scopes(id),
  attempt_id uuid NOT NULL REFERENCES project_assistant.generation_attempts(id),
  snapshot_id uuid REFERENCES project_assistant.context_snapshots(id),
  claim jsonb NOT NULL,
  source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[a-f0-9]{64}$'),
  kind text NOT NULL CHECK (kind IN ('answer','context-extraction')),
  model text NOT NULL,
  input_limit bigint NOT NULL CHECK (input_limit > 0),
  window_limit bigint NOT NULL CHECK (window_limit > 0),
  expires_at timestamptz NOT NULL,
  CHECK ((kind='answer')=(snapshot_id IS NOT NULL))
);
CREATE TABLE project_assistant.official_memory_egress_audits (
  id uuid PRIMARY KEY,
  ticket_id uuid NOT NULL REFERENCES project_assistant.official_memory_tickets(id),
  binding_generation bigint NOT NULL,
  request_body text NOT NULL CHECK (octet_length(request_body)<=4000000),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  input_tokens bigint NOT NULL CHECK (input_tokens BETWEEN 0 AND 9007199254740991),
  output_tokens bigint NOT NULL CHECK (output_tokens BETWEEN 1 AND 9007199254740991),
  provider_headers jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(provider_headers)='object'),
  retry integer NOT NULL CHECK (retry BETWEEN 0 AND 1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(ticket_id,retry),
  CHECK (jsonb_typeof(request_body::jsonb)='object')
);
CREATE TABLE project_assistant.official_memory_tool_receipts (
  id uuid PRIMARY KEY,
  scope_id uuid NOT NULL REFERENCES project_assistant.official_memory_scopes(id),
  asset_id uuid REFERENCES project_assistant.official_memory_assets(id),
  attempt_id uuid NOT NULL REFERENCES project_assistant.generation_attempts(id),
  tool_call_id text NOT NULL,
  request jsonb NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(attempt_id,tool_call_id)
);
CREATE TRIGGER official_egress_immutable BEFORE UPDATE OR DELETE ON project_assistant.official_memory_egress_audits
  FOR EACH ROW EXECUTE FUNCTION project_assistant.protect_context_history();
CREATE TRIGGER official_tool_receipt_immutable BEFORE UPDATE OR DELETE ON project_assistant.official_memory_tool_receipts
  FOR EACH ROW EXECUTE FUNCTION project_assistant.protect_context_history();

CREATE FUNCTION project_assistant.invalidate_official_memory(project uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  UPDATE project_assistant.official_memory_workspaces SET generation=generation+1,updated_at=clock_timestamp() WHERE project_id=project;
  UPDATE project_assistant.official_memory_scopes SET state='revoking',next_attempt_at=clock_timestamp()
    WHERE project_id=project AND state NOT IN ('retired','revoking');
END;
$$;
CREATE FUNCTION project_assistant.official_memory_project_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.context_version,NEW.status,NEW.owner_subject,NEW.name,NEW.description) IS DISTINCT FROM ROW(OLD.context_version,OLD.status,OLD.owner_subject,OLD.name,OLD.description) THEN
    PERFORM project_assistant.invalidate_official_memory(NEW.id);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER official_memory_project_changed AFTER UPDATE ON project_assistant.projects
  FOR EACH ROW EXECUTE FUNCTION project_assistant.official_memory_project_changed();
CREATE FUNCTION project_assistant.official_memory_source_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE project uuid;
BEGIN
  IF TG_TABLE_NAME='withdrawn_messages' THEN
    SELECT c.project_id INTO project FROM project_assistant.messages m JOIN project_assistant.conversations c ON c.id=m.conversation_id WHERE m.id=CASE WHEN TG_OP='DELETE' THEN OLD.message_id ELSE NEW.message_id END;
  ELSIF TG_TABLE_NAME='conversation_completion_events' THEN
    IF NEW.valid THEN RETURN NEW; END IF;
    SELECT project_id INTO project FROM project_assistant.conversations WHERE id=NEW.conversation_id;
  ELSIF TG_OP='DELETE' THEN project=OLD.project_id;
  ELSE project=NEW.project_id;
  END IF;
  PERFORM p.id FROM project_assistant.projects p WHERE p.id=project FOR UPDATE;
  PERFORM project_assistant.invalidate_official_memory(project);
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$$;
CREATE TRIGGER official_memory_member_changed AFTER INSERT OR UPDATE OR DELETE ON project_assistant.project_members
  FOR EACH ROW EXECUTE FUNCTION project_assistant.official_memory_source_changed();
CREATE TRIGGER official_memory_room_changed AFTER INSERT OR UPDATE OR DELETE ON project_assistant.conversation_participants
  FOR EACH ROW EXECUTE FUNCTION project_assistant.official_memory_source_changed();
CREATE TRIGGER official_memory_repository_changed AFTER INSERT OR UPDATE OR DELETE ON project_assistant.official_memory_repositories
  FOR EACH ROW EXECUTE FUNCTION project_assistant.official_memory_source_changed();
CREATE TRIGGER official_memory_document_changed AFTER INSERT OR UPDATE OR DELETE ON project_assistant.official_memory_documents
  FOR EACH ROW EXECUTE FUNCTION project_assistant.official_memory_source_changed();
CREATE TRIGGER official_memory_message_withdrawn AFTER INSERT OR DELETE ON project_assistant.withdrawn_messages
  FOR EACH ROW EXECUTE FUNCTION project_assistant.official_memory_source_changed();
CREATE TRIGGER official_memory_event_invalidated AFTER UPDATE OF valid ON project_assistant.conversation_completion_events
  FOR EACH ROW WHEN (OLD.valid AND NOT NEW.valid) EXECUTE FUNCTION project_assistant.official_memory_source_changed();

DO $$ DECLARE relation text; BEGIN
  FOREACH relation IN ARRAY ARRAY['official_memory_workspaces','official_memory_repositories','official_memory_documents','official_memory_scopes','official_memory_assets','official_memory_writebacks','official_memory_legacy_mappings','official_memory_users','official_memory_tickets','official_memory_egress_audits','official_memory_tool_receipts'] LOOP
    EXECUTE format('REVOKE ALL ON project_assistant.%I FROM PUBLIC',relation);
    EXECUTE format('ALTER TABLE project_assistant.%I ENABLE ROW LEVEL SECURITY',relation);
    EXECUTE format('CREATE POLICY service_read ON project_assistant.%I FOR SELECT USING(true)',relation);
    EXECUTE format('CREATE POLICY service_append ON project_assistant.%I FOR INSERT WITH CHECK(true)',relation);
    EXECUTE format('CREATE POLICY service_update ON project_assistant.%I FOR UPDATE USING(true) WITH CHECK(true)',relation);
  END LOOP;
END $$;
