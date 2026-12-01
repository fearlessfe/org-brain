ALTER TABLE project_assistant.conversation_checkpoint_state
  ADD COLUMN consecutive_failures integer NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION project_assistant.invalidate_conversation_checkpoint(target uuid) RETURNS void LANGUAGE sql AS $$
  UPDATE project_assistant.conversation_checkpoint_state
  SET epoch=epoch+1,cursor=0,checkpoint_id=NULL,requested=true,urgent=true,
      consecutive_failures=0,worker_id=NULL,lease_until=NULL,next_attempt_at=clock_timestamp()
  WHERE conversation_id=target;
$$;
