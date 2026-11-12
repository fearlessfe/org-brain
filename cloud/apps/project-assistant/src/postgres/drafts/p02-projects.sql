CREATE SCHEMA project_assistant;
REVOKE ALL ON SCHEMA project_assistant FROM PUBLIC;

CREATE TABLE project_assistant.projects (
  id uuid PRIMARY KEY,
  owner_subject uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 4000),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9007199254740991),
  context_version bigint NOT NULL DEFAULT 0 CHECK (context_version BETWEEN 0 AND 9007199254740991),
  position bigserial NOT NULL UNIQUE CHECK (position <= 9007199254740991),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, owner_subject)
);
CREATE INDEX projects_owner_updated ON project_assistant.projects (owner_subject, updated_at, id);

CREATE TABLE project_assistant.project_members (
  project_id uuid NOT NULL REFERENCES project_assistant.projects(id),
  subject uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'member')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  PRIMARY KEY (project_id, subject)
);
CREATE UNIQUE INDEX project_one_owner ON project_assistant.project_members(project_id) WHERE role = 'owner';
ALTER TABLE project_assistant.projects ADD CONSTRAINT project_owner_is_member
  FOREIGN KEY (id, owner_subject) REFERENCES project_assistant.project_members(project_id, subject)
  DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX project_members_subject ON project_assistant.project_members(subject, project_id) WHERE status = 'active';

CREATE TABLE project_assistant.conversations (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES project_assistant.projects(id),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  thread_id text NOT NULL UNIQUE CHECK (length(thread_id) > 0),
  resource_id text NOT NULL UNIQUE CHECK (length(resource_id) > 0),
  position bigserial NOT NULL UNIQUE CHECK (position <= 9007199254740991),
  next_message_sequence bigint NOT NULL DEFAULT 1 CHECK (next_message_sequence BETWEEN 1 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, project_id)
);
CREATE INDEX conversations_project_position ON project_assistant.conversations(project_id, position);
CREATE INDEX conversations_project_updated ON project_assistant.conversations(project_id, updated_at, id);

CREATE TABLE project_assistant.conversation_participants (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL,
  project_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('user', 'assistant')),
  subject uuid,
  assistant_id text,
  CHECK ((kind = 'user' AND subject IS NOT NULL AND assistant_id IS NULL)
      OR (kind = 'assistant' AND subject IS NULL AND assistant_id IS NOT NULL AND length(assistant_id) BETWEEN 1 AND 128)),
  FOREIGN KEY (conversation_id, project_id) REFERENCES project_assistant.conversations(id, project_id),
  FOREIGN KEY (project_id, subject) REFERENCES project_assistant.project_members(project_id, subject),
  UNIQUE (id, conversation_id)
);
CREATE UNIQUE INDEX conversation_human_participant ON project_assistant.conversation_participants(conversation_id, subject) WHERE kind = 'user';
CREATE UNIQUE INDEX conversation_assistant_participant ON project_assistant.conversation_participants(conversation_id) WHERE kind = 'assistant';

CREATE TABLE project_assistant.messages (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES project_assistant.conversations(id),
  turn_id uuid NOT NULL,
  participant_id uuid NOT NULL,
  text text NOT NULL CHECK (length(text) <= 128000),
  sequence bigint NOT NULL CHECK (sequence BETWEEN 1 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (participant_id, conversation_id) REFERENCES project_assistant.conversation_participants(id, conversation_id),
  UNIQUE (conversation_id, sequence),
  UNIQUE (turn_id, participant_id)
);
CREATE INDEX messages_turn ON project_assistant.messages(turn_id);

CREATE TABLE project_assistant.operation_receipts (
  subject uuid NOT NULL,
  request_id uuid NOT NULL,
  operation text NOT NULL,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  response jsonb NOT NULL,
  PRIMARY KEY (subject, request_id)
);

CREATE FUNCTION project_assistant.protect_participant_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Conversation participant identity is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER conversation_participant_identity_immutable
  BEFORE UPDATE ON project_assistant.conversation_participants
  FOR EACH ROW EXECUTE FUNCTION project_assistant.protect_participant_identity();

CREATE FUNCTION project_assistant.protect_message_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Committed message is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER committed_message_immutable
  BEFORE UPDATE ON project_assistant.messages
  FOR EACH ROW EXECUTE FUNCTION project_assistant.protect_message_history();
