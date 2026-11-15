CREATE TABLE project_assistant.discussion_history_projection (
  conversation_id uuid PRIMARY KEY REFERENCES project_assistant.conversations(id),
  cursor bigint NOT NULL DEFAULT 0
);
CREATE TABLE project_assistant.memory_history_bindings (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES project_assistant.projects(id),
  subject uuid NOT NULL,
  context_version bigint NOT NULL,
  source_event_id bigint NOT NULL REFERENCES project_assistant.conversation_completion_events(id),
  message_id uuid NOT NULL,
  start_offset integer NOT NULL,
  record jsonb NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','synced','unverifiable','retired')),
  remote_ids text[] NOT NULL DEFAULT '{}',
  failure_reason text CHECK (failure_reason IN ('unverified','unsupported','unavailable','timeout','invalid-source')),
  attempts bigint NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  worker_id uuid,
  generation bigint NOT NULL DEFAULT 0,
  lease_until timestamptz,
  FOREIGN KEY(project_id,context_version) REFERENCES project_assistant.context_versions(project_id,version),
  UNIQUE(subject,source_event_id,message_id,start_offset),
  CHECK (record->>'recordId'=id::text),
  CHECK (jsonb_array_length(record->'sources')=1),
  CHECK (record->'sources'->0->>'kind'='discussion'),
  CHECK (record->'sources'->0->>'messageId'=message_id::text),
  CHECK (record->'sources'->0->>'subject'=subject::text),
  CHECK (record->'sources'->0->>'projectId'=project_id::text),
  CHECK ((record->'sources'->0->>'contextVersion')::bigint=context_version),
  CHECK (state<>'synced' OR cardinality(remote_ids)>0),
  CHECK (state<>'retired' OR cardinality(remote_ids)=0)
);
CREATE INDEX memory_history_remote_ids ON project_assistant.memory_history_bindings USING gin(remote_ids);
CREATE INDEX memory_history_due ON project_assistant.memory_history_bindings(next_attempt_at) WHERE state<>'retired';
CREATE INDEX memory_history_event ON project_assistant.memory_history_bindings(source_event_id);
CREATE OR REPLACE FUNCTION project_assistant.invalidate_conversation_checkpoint(target uuid) RETURNS void LANGUAGE sql AS $$
  UPDATE project_assistant.conversation_checkpoint_state
  SET epoch=epoch+1,cursor=0,checkpoint_id=NULL,requested=true,urgent=true,
      worker_id=NULL,lease_until=NULL,next_attempt_at=clock_timestamp()
  WHERE conversation_id=target;
  UPDATE project_assistant.memory_history_bindings b SET state='unverifiable',next_attempt_at=clock_timestamp()
  FROM project_assistant.conversation_completion_events e
  WHERE e.id=b.source_event_id AND e.conversation_id=target AND NOT e.valid AND b.state<>'retired';
$$;
CREATE OR REPLACE VIEW project_assistant.memory_discussion_messages AS
SELECT t.project_id,a.context_version,a.id AS attempt_id,m.id AS message_id,
  m.conversation_id,m.turn_id,m.text,m.sequence,
  CASE WHEN cp.kind='user' THEN jsonb_build_object('kind','user','subject',cp.subject)
    ELSE jsonb_build_object('kind','assistant','assistantId',cp.assistant_id) END AS author
FROM project_assistant.turns t
JOIN project_assistant.generation_attempts a ON a.id=t.current_attempt_id
JOIN project_assistant.context_snapshots s ON s.attempt_id=a.id AND s.project_id=t.project_id AND s.context_version=a.context_version
JOIN project_assistant.messages m ON m.id=t.message_id OR m.id=(a.state->>'messageId')::uuid
JOIN project_assistant.conversation_participants cp ON cp.id=m.participant_id
WHERE a.state->>'kind'='completed' AND m.conversation_id=t.conversation_id AND m.turn_id=t.id AND length(m.text)>0
  AND NOT EXISTS(SELECT 1 FROM project_assistant.withdrawn_messages w WHERE w.message_id IN(t.message_id,(a.state->>'messageId')::uuid));
ALTER TABLE project_assistant.messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible_message ON project_assistant.messages FOR SELECT USING (
  NOT EXISTS(SELECT 1 FROM project_assistant.withdrawn_messages w WHERE w.message_id=messages.id)
);
CREATE POLICY append_message ON project_assistant.messages FOR INSERT WITH CHECK(true);
CREATE OR REPLACE FUNCTION project_assistant.withdraw_checkpoint_source() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE thread uuid;
BEGIN
  PERFORM p.id FROM project_assistant.projects p JOIN project_assistant.conversations c ON c.project_id=p.id
    JOIN project_assistant.messages m ON m.conversation_id=c.id WHERE m.id=NEW.message_id FOR UPDATE OF p;
  SELECT conversation_id INTO thread FROM project_assistant.messages WHERE id=NEW.message_id;
  UPDATE project_assistant.conversation_completion_events SET valid=false
    WHERE user_message_id=NEW.message_id OR assistant_message_id=NEW.message_id;
  PERFORM project_assistant.invalidate_conversation_checkpoint(thread);
  RETURN NEW;
END;
$$;
ALTER TABLE project_assistant.context_snapshots ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible_snapshot ON project_assistant.context_snapshots FOR SELECT USING (
  NOT EXISTS(SELECT 1 FROM project_assistant.withdrawn_messages w WHERE w.message_id::text=payload->'currentMessage'->>'id'
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'history') m WHERE m->>'id'=w.message_id::text)
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'memory'->'records') r,
      jsonb_array_elements(r->'sources') source WHERE COALESCE(source->>'messageId',source->'source'->>'messageId')=w.message_id::text))
  AND NOT EXISTS(SELECT 1 FROM project_assistant.snapshot_checkpoints sc
    JOIN project_assistant.conversation_checkpoints c ON c.id=sc.checkpoint_id
    JOIN project_assistant.conversation_checkpoint_state state ON state.conversation_id=c.conversation_id
    WHERE sc.snapshot_id=context_snapshots.id AND c.epoch<>state.epoch)
);
CREATE POLICY append_snapshot ON project_assistant.context_snapshots FOR INSERT WITH CHECK(true);
CREATE POLICY immutable_message_update ON project_assistant.messages FOR UPDATE USING(true) WITH CHECK(true);
CREATE POLICY immutable_snapshot_update ON project_assistant.context_snapshots FOR UPDATE USING(true) WITH CHECK(true);

CREATE OR REPLACE FUNCTION project_assistant.delete_checkpoint_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM p.id FROM project_assistant.projects p JOIN project_assistant.conversations c ON c.project_id=p.id
    WHERE c.id=OLD.conversation_id FOR UPDATE OF p;
  UPDATE project_assistant.conversation_completion_events SET valid=false
    WHERE user_message_id=OLD.id OR assistant_message_id=OLD.id;
  PERFORM project_assistant.invalidate_conversation_checkpoint(OLD.conversation_id);
  RETURN OLD;
END;
$$;
