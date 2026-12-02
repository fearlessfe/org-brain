ALTER TABLE project_assistant.conversations ADD COLUMN pi_store_id uuid;

ALTER TABLE project_assistant.turns ADD COLUMN pi_chat boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT pi_chat_mode CHECK (NOT pi_chat OR mode->>'kind' = 'chat');

DROP INDEX project_assistant.conversation_active_turn;
CREATE UNIQUE INDEX conversation_active_exclusive_turn ON project_assistant.turns(conversation_id)
  WHERE active AND NOT pi_chat;
CREATE INDEX conversation_active_queue ON project_assistant.turns(conversation_id) WHERE active;

CREATE VIEW project_assistant.room_generation_heads AS
  SELECT DISTINCT ON (t.conversation_id)
    t.conversation_id, t.id AS turn_id, t.requested_by, t.pi_chat, a.created_at, a.state->>'kind' AS state
  FROM project_assistant.turns t
  JOIN project_assistant.generation_attempts a ON a.id=t.current_attempt_id
  JOIN project_assistant.messages m ON m.id=t.message_id
  WHERE t.active
  ORDER BY t.conversation_id, m.sequence;
