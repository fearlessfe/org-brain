CREATE TABLE project_assistant.turns (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  message_id uuid,
  requested_by uuid NOT NULL,
  request_id uuid NOT NULL,
  input_fingerprint text NOT NULL CHECK (input_fingerprint ~ '^[a-f0-9]{64}$'),
  mode jsonb NOT NULL,
  current_attempt_id uuid NOT NULL,
  active boolean NOT NULL DEFAULT true,
  next_event_sequence bigint NOT NULL DEFAULT 1 CHECK (next_event_sequence BETWEEN 1 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, conversation_id),
  UNIQUE (requested_by, request_id),
  FOREIGN KEY (conversation_id, project_id) REFERENCES project_assistant.conversations(id, project_id),
  FOREIGN KEY (project_id, requested_by) REFERENCES project_assistant.project_members(project_id, subject)
);
CREATE UNIQUE INDEX conversation_active_turn ON project_assistant.turns(conversation_id) WHERE active;
CREATE INDEX turns_project_active ON project_assistant.turns(project_id) WHERE active;

CREATE TABLE project_assistant.generation_attempts (
  id uuid PRIMARY KEY,
  turn_id uuid NOT NULL REFERENCES project_assistant.turns(id) DEFERRABLE INITIALLY DEFERRED,
  number bigint NOT NULL CHECK (number BETWEEN 1 AND 9007199254740991),
  state jsonb NOT NULL CHECK (state->>'kind' IN ('queued','extracting','streaming','completed','interrupted','cancelled','failed')),
  usage jsonb,
  snapshot_id uuid,
  context_version bigint CHECK (context_version BETWEEN 0 AND 9007199254740991),
  checkpoint_text text NOT NULL DEFAULT '' CHECK (length(checkpoint_text) <= 128000),
  checkpoint_sequence bigint NOT NULL DEFAULT 0 CHECK (checkpoint_sequence BETWEEN 0 AND 9007199254740991),
  worker_id text,
  generation bigint NOT NULL DEFAULT 0 CHECK (generation BETWEEN 0 AND 9007199254740991),
  lease_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, turn_id),
  UNIQUE (turn_id, number),
  CHECK ((worker_id IS NULL) = (lease_expires_at IS NULL)),
  CHECK ((snapshot_id IS NULL) = (context_version IS NULL))
);
CREATE INDEX generation_queued ON project_assistant.generation_attempts(created_at, id) WHERE state->>'kind' = 'queued';
CREATE INDEX generation_expiring ON project_assistant.generation_attempts(lease_expires_at) WHERE lease_expires_at IS NOT NULL;
ALTER TABLE project_assistant.turns ADD CONSTRAINT turn_current_attempt
  FOREIGN KEY (current_attempt_id, id) REFERENCES project_assistant.generation_attempts(id, turn_id)
  DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE project_assistant.messages ADD CONSTRAINT message_turn_conversation
  FOREIGN KEY (turn_id, conversation_id) REFERENCES project_assistant.turns(id, conversation_id);
ALTER TABLE project_assistant.messages ADD CONSTRAINT message_turn_identity UNIQUE (id, conversation_id, turn_id);
ALTER TABLE project_assistant.turns ADD CONSTRAINT turn_user_message
  FOREIGN KEY (message_id, conversation_id, id) REFERENCES project_assistant.messages(id, conversation_id, turn_id)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE project_assistant.turn_events (
  turn_id uuid NOT NULL REFERENCES project_assistant.turns(id),
  attempt_id uuid NOT NULL,
  sequence bigint NOT NULL CHECK (sequence BETWEEN 1 AND 9007199254740991),
  event jsonb NOT NULL,
  PRIMARY KEY (turn_id, sequence),
  FOREIGN KEY (attempt_id, turn_id) REFERENCES project_assistant.generation_attempts(id, turn_id)
);
CREATE TRIGGER committed_turn_event_immutable BEFORE UPDATE ON project_assistant.turn_events
  FOR EACH ROW EXECUTE FUNCTION project_assistant.protect_message_history();

CREATE TABLE project_assistant.generation_effects (
  turn_id uuid NOT NULL REFERENCES project_assistant.turns(id),
  kind text NOT NULL CHECK (kind IN ('context','proposal')),
  fingerprint text NOT NULL,
  context_version bigint NOT NULL,
  event_sequence bigint NOT NULL,
  PRIMARY KEY (turn_id, kind),
  FOREIGN KEY (turn_id, event_sequence) REFERENCES project_assistant.turn_events(turn_id, sequence)
);
