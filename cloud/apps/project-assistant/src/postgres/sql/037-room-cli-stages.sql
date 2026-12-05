ALTER TABLE project_assistant.turns ADD COLUMN room_cli jsonb;
ALTER TABLE project_assistant.generation_attempts ADD COLUMN room_cli_authorizer uuid;
ALTER TABLE project_assistant.execution_hosts ADD COLUMN room_stage_agents text[], ADD COLUMN room_stage_seen timestamptz;

-- Older services can still serve ordinary turns but may not claim a structured CLI request.
ALTER VIEW project_assistant.room_generation_heads RENAME TO generation_heads_v2;
CREATE VIEW project_assistant.room_generation_heads AS
  SELECT h.* FROM project_assistant.generation_heads_v2 h
  JOIN project_assistant.turns t ON t.id=h.turn_id WHERE t.room_cli IS NULL;

CREATE FUNCTION project_assistant.check_room_cli_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM project_assistant.turns t JOIN project_assistant.projects p ON p.id=t.project_id
    WHERE t.id=NEW.turn_id AND t.room_cli IS NOT NULL
      AND (NEW.room_cli_authorizer IS DISTINCT FROM t.requested_by OR p.owner_subject<>t.requested_by))
  THEN RAISE EXCEPTION 'Room CLI attempt requires owner authorization'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER check_room_cli_attempt BEFORE INSERT ON project_assistant.generation_attempts
  FOR EACH ROW EXECUTE FUNCTION project_assistant.check_room_cli_attempt();

-- Preserve v1 receipts, including indeterminate work, and fence v1 dispatch during a rolling upgrade.
UPDATE project_assistant.room_cli_runs SET phase='failed',digest=NULL,answer='Legacy CLI dispatch retired during upgrade.'
  WHERE phase IN ('queued','running');
CREATE POLICY retired_dispatch ON project_assistant.room_cli_runs AS RESTRICTIVE FOR INSERT WITH CHECK(false);

CREATE TABLE project_assistant.room_cli_stages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  turn_id uuid NOT NULL REFERENCES project_assistant.turns(id),
  snapshot_id uuid NOT NULL REFERENCES project_assistant.context_snapshots(id),
  host_id uuid NOT NULL REFERENCES project_assistant.execution_hosts(id),
  stage_index integer NOT NULL CHECK(stage_index BETWEEN 0 AND 7),
  phase text NOT NULL DEFAULT 'queued' CHECK(phase IN ('queued','claimed','running','complete','failed','retired')),
  started boolean NOT NULL DEFAULT false,
  digest text UNIQUE,
  answer text,
  UNIQUE(snapshot_id,stage_index)
);
CREATE UNIQUE INDEX room_cli_stage_completion ON project_assistant.room_cli_stages(turn_id,stage_index) WHERE phase='complete';
CREATE INDEX room_cli_stage_queue ON project_assistant.room_cli_stages(host_id,phase) WHERE phase IN ('queued','claimed','running');
CREATE INDEX room_cli_stage_history ON project_assistant.room_cli_stages(turn_id,stage_index);
ALTER TABLE project_assistant.room_cli_stages ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_read ON project_assistant.room_cli_stages FOR SELECT USING(true);
CREATE POLICY service_append ON project_assistant.room_cli_stages FOR INSERT WITH CHECK(true);
CREATE POLICY service_update ON project_assistant.room_cli_stages FOR UPDATE USING(true) WITH CHECK(true);

CREATE FUNCTION project_assistant.retire_room_cli_stages() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE project_assistant.room_cli_stages SET phase='retired',digest=NULL
    WHERE turn_id=NEW.id AND phase IN ('queued','claimed','running');
  RETURN NEW;
END;
$$;
CREATE TRIGGER retire_room_cli_stages AFTER UPDATE OF active,current_attempt_id ON project_assistant.turns
  FOR EACH ROW WHEN (NEW.room_cli IS NOT NULL AND (NOT NEW.active OR NEW.current_attempt_id<>OLD.current_attempt_id))
  EXECUTE FUNCTION project_assistant.retire_room_cli_stages();
