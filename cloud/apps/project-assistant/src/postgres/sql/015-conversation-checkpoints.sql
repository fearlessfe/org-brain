CREATE TABLE project_assistant.long_conversation_workspaces (
  project_id uuid PRIMARY KEY REFERENCES project_assistant.projects(id),
  enabled boolean NOT NULL DEFAULT false
);
CREATE TABLE project_assistant.conversation_checkpoint_state (
  conversation_id uuid PRIMARY KEY REFERENCES project_assistant.conversations(id),
  epoch bigint NOT NULL DEFAULT 0,
  cursor bigint NOT NULL DEFAULT 0,
  checkpoint_id uuid,
  requested boolean NOT NULL DEFAULT true,
  urgent boolean NOT NULL DEFAULT false,
  worker_id uuid,
  generation bigint NOT NULL DEFAULT 0,
  lease_until timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE project_assistant.conversation_completion_events (
  id bigserial PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES project_assistant.conversations(id),
  turn_id uuid NOT NULL REFERENCES project_assistant.turns(id),
  attempt_id uuid NOT NULL UNIQUE REFERENCES project_assistant.generation_attempts(id),
  user_message_id uuid NOT NULL,
  assistant_message_id uuid NOT NULL,
  valid boolean NOT NULL DEFAULT true
);
CREATE INDEX conversation_completion_cursor ON project_assistant.conversation_completion_events(conversation_id,id) WHERE valid;
CREATE TABLE project_assistant.conversation_checkpoints (
  id uuid PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES project_assistant.conversations(id),
  epoch bigint NOT NULL,
  cursor bigint NOT NULL,
  parent_id uuid REFERENCES project_assistant.conversation_checkpoints(id),
  payload jsonb NOT NULL,
  input_fingerprint text NOT NULL CHECK (input_fingerprint ~ '^[a-f0-9]{64}$'),
  model text NOT NULL,
  template_version text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(conversation_id,epoch,cursor)
);
CREATE TABLE project_assistant.conversation_checkpoint_sources (
  checkpoint_id uuid NOT NULL REFERENCES project_assistant.conversation_checkpoints(id),
  event_id bigint NOT NULL REFERENCES project_assistant.conversation_completion_events(id),
  PRIMARY KEY(checkpoint_id,event_id)
);
CREATE TABLE project_assistant.snapshot_checkpoints (
  snapshot_id uuid PRIMARY KEY REFERENCES project_assistant.context_snapshots(id),
  checkpoint_id uuid NOT NULL REFERENCES project_assistant.conversation_checkpoints(id),
  template_version text NOT NULL
);
-- Tombstones hide original text immediately; physical deletion can be delayed by audit foreign keys.
CREATE TABLE project_assistant.withdrawn_messages (
  message_id uuid PRIMARY KEY REFERENCES project_assistant.messages(id),
  withdrawn_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION project_assistant.invalidate_conversation_checkpoint(target uuid) RETURNS void LANGUAGE sql AS $$
  UPDATE project_assistant.conversation_checkpoint_state
  SET epoch=epoch+1,cursor=0,checkpoint_id=NULL,requested=true,urgent=true,
      worker_id=NULL,lease_until=NULL,next_attempt_at=clock_timestamp()
  WHERE conversation_id=target;
$$;
CREATE FUNCTION project_assistant.track_conversation_completion() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE thread uuid; question uuid;
BEGIN
  SELECT conversation_id,message_id INTO thread,question FROM project_assistant.turns
    WHERE id=NEW.turn_id AND current_attempt_id=NEW.id;
  IF thread IS NULL THEN RETURN NEW; END IF;
  IF OLD.state->>'kind'='completed' AND NEW.state IS DISTINCT FROM OLD.state THEN
    UPDATE project_assistant.conversation_completion_events SET valid=false WHERE attempt_id=NEW.id;
    PERFORM project_assistant.invalidate_conversation_checkpoint(thread);
  END IF;
  IF NEW.state->>'kind'='completed' AND OLD.state->>'kind'<>'completed' THEN
    INSERT INTO project_assistant.conversation_completion_events(conversation_id,turn_id,attempt_id,user_message_id,assistant_message_id)
    VALUES(thread,NEW.turn_id,NEW.id,question,(NEW.state->>'messageId')::uuid) ON CONFLICT DO NOTHING;
    INSERT INTO project_assistant.conversation_checkpoint_state(conversation_id) VALUES(thread)
      ON CONFLICT(conversation_id) DO UPDATE SET requested=true;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER conversation_completion AFTER UPDATE OF state ON project_assistant.generation_attempts
  FOR EACH ROW EXECUTE FUNCTION project_assistant.track_conversation_completion();
CREATE FUNCTION project_assistant.track_checkpoint_attempt_replacement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.current_attempt_id IS DISTINCT FROM OLD.current_attempt_id AND EXISTS
    (SELECT 1 FROM project_assistant.conversation_completion_events WHERE attempt_id=OLD.current_attempt_id AND valid) THEN
    UPDATE project_assistant.conversation_completion_events SET valid=false WHERE attempt_id=OLD.current_attempt_id;
    PERFORM project_assistant.invalidate_conversation_checkpoint(NEW.conversation_id);
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER checkpoint_attempt_replacement AFTER UPDATE OF current_attempt_id ON project_assistant.turns
  FOR EACH ROW EXECUTE FUNCTION project_assistant.track_checkpoint_attempt_replacement();
CREATE FUNCTION project_assistant.withdraw_checkpoint_source() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE thread uuid;
BEGIN
  SELECT conversation_id INTO thread FROM project_assistant.messages WHERE id=NEW.message_id;
  UPDATE project_assistant.conversation_completion_events SET valid=false
    WHERE user_message_id=NEW.message_id OR assistant_message_id=NEW.message_id;
  PERFORM project_assistant.invalidate_conversation_checkpoint(thread);
  RETURN NEW;
END;
$$;
CREATE TRIGGER checkpoint_source_withdrawn AFTER INSERT ON project_assistant.withdrawn_messages
  FOR EACH ROW EXECUTE FUNCTION project_assistant.withdraw_checkpoint_source();
CREATE FUNCTION project_assistant.delete_checkpoint_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE project_assistant.conversation_completion_events SET valid=false
    WHERE user_message_id=OLD.id OR assistant_message_id=OLD.id;
  PERFORM project_assistant.invalidate_conversation_checkpoint(OLD.conversation_id);
  RETURN OLD;
END;
$$;
CREATE TRIGGER checkpoint_source_deleted BEFORE DELETE ON project_assistant.messages
  FOR EACH ROW EXECUTE FUNCTION project_assistant.delete_checkpoint_source();
INSERT INTO project_assistant.conversation_completion_events(conversation_id,turn_id,attempt_id,user_message_id,assistant_message_id)
SELECT t.conversation_id,t.id,a.id,t.message_id,(a.state->>'messageId')::uuid
FROM project_assistant.turns t JOIN project_assistant.generation_attempts a ON a.id=t.current_attempt_id
JOIN project_assistant.messages answer ON answer.id=(a.state->>'messageId')::uuid
WHERE a.state->>'kind'='completed' AND t.message_id IS NOT NULL ORDER BY answer.sequence;
INSERT INTO project_assistant.conversation_checkpoint_state(conversation_id)
SELECT DISTINCT conversation_id FROM project_assistant.conversation_completion_events;
ALTER TABLE project_assistant.conversation_checkpoints ADD CONSTRAINT checkpoint_payload_scope CHECK (
  payload->>'id'=id::text AND payload->>'conversationId'=conversation_id::text
  AND (payload->>'epoch')::bigint=epoch AND (payload->>'cursor')::bigint=cursor
  AND payload->>'kind'='conversation-checkpoint' AND payload->>'version'='1'
);
CREATE TRIGGER committed_checkpoint_immutable BEFORE UPDATE OR DELETE ON project_assistant.conversation_checkpoints
  FOR EACH ROW EXECUTE FUNCTION project_assistant.protect_message_history();
