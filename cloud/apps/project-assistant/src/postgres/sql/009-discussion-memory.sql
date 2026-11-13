ALTER TABLE project_assistant.memory_sync_versions
  ADD UNIQUE (outbox_id,project_id,subject,context_version);
ALTER TABLE project_assistant.memory_bindings
  ALTER COLUMN outbox_id DROP NOT NULL,
  ALTER COLUMN entry_id DROP NOT NULL,
  DROP CONSTRAINT memory_bindings_project_id_subject_context_version_fkey,
  ADD COLUMN discussion_message_id uuid REFERENCES project_assistant.messages(id),
  ADD COLUMN discussion_attempt_id uuid REFERENCES project_assistant.generation_attempts(id),
  ADD COLUMN discussion_start integer,
  ADD FOREIGN KEY (project_id,context_version)
    REFERENCES project_assistant.context_versions(project_id,version),
  ADD FOREIGN KEY (outbox_id,project_id,subject,context_version)
    REFERENCES project_assistant.memory_sync_versions(outbox_id,project_id,subject,context_version),
  ADD CONSTRAINT memory_binding_source_kind CHECK (
    (entry_id IS NOT NULL AND outbox_id IS NOT NULL AND discussion_message_id IS NULL
      AND discussion_attempt_id IS NULL AND discussion_start IS NULL AND NOT (record->'sources'->0 ? 'kind'))
    OR
    (entry_id IS NULL AND outbox_id IS NULL AND discussion_message_id IS NOT NULL
      AND discussion_attempt_id IS NOT NULL AND discussion_start IS NOT NULL AND discussion_start>=0
      AND record->'sources'->0->>'kind' IS NOT DISTINCT FROM 'discussion'
      AND record->'sources'->0->>'messageId' IS NOT DISTINCT FROM discussion_message_id::text
      AND record->'sources'->0->>'attemptId' IS NOT DISTINCT FROM discussion_attempt_id::text
      AND (record->'sources'->0->>'start')::integer IS NOT DISTINCT FROM discussion_start)
  );
CREATE UNIQUE INDEX memory_discussion_chunks ON project_assistant.memory_bindings
  (project_id,subject,context_version,discussion_message_id,discussion_start)
  WHERE discussion_message_id IS NOT NULL;
CREATE INDEX memory_discussion_attempts ON project_assistant.memory_bindings
  (project_id,subject,context_version,discussion_attempt_id) WHERE discussion_attempt_id IS NOT NULL;

CREATE VIEW project_assistant.memory_discussion_messages AS
SELECT t.project_id,a.context_version,a.id AS attempt_id,m.id AS message_id,
  m.conversation_id,m.turn_id,m.text,m.sequence,
  CASE WHEN cp.kind='user' THEN jsonb_build_object('kind','user','subject',cp.subject)
    ELSE jsonb_build_object('kind','assistant','assistantId',cp.assistant_id) END AS author
FROM project_assistant.turns t
JOIN project_assistant.generation_attempts a ON a.id=t.current_attempt_id
JOIN project_assistant.context_snapshots s ON s.attempt_id=a.id AND s.project_id=t.project_id
  AND s.context_version=a.context_version
JOIN project_assistant.messages m ON m.id=t.message_id OR m.id=(a.state->>'messageId')::uuid
JOIN project_assistant.conversation_participants cp ON cp.id=m.participant_id
WHERE a.state->>'kind'='completed' AND m.conversation_id=t.conversation_id
  AND m.turn_id=t.id AND length(m.text)>0;
