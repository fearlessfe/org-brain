-- Upgrade project_members.role to support owner/maintainer/member and add invitations + 5-source revocation.
DO $$
DECLARE
  constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'project_assistant.project_members'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ~ '\mrole\M'
  LOOP
    EXECUTE format('ALTER TABLE project_assistant.project_members DROP CONSTRAINT %I', constraint_name);
  END LOOP;
END $$;

ALTER TABLE project_assistant.project_members
  ALTER COLUMN role SET DEFAULT 'member',
  ADD CONSTRAINT project_members_role_check CHECK (role IN ('owner', 'maintainer', 'member'));

UPDATE project_assistant.project_members pm
SET role = 'member'
FROM project_assistant.projects p
WHERE p.id = pm.project_id
  AND pm.subject <> p.owner_subject
  AND pm.role NOT IN ('maintainer', 'member');

INSERT INTO project_assistant.project_members(project_id, subject, role, status)
SELECT p.id, p.owner_subject, 'owner', 'active'
FROM project_assistant.projects p
ON CONFLICT (project_id, subject) DO UPDATE SET role = 'owner';

CREATE TABLE project_assistant.project_invitations (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES project_assistant.projects(id),
  kind text NOT NULL CHECK (kind IN ('email', 'token')),
  target_email text,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('maintainer', 'member')),
  conversation_ids uuid[] NOT NULL DEFAULT '{}'::uuid[] CHECK (cardinality(conversation_ids) <= 20),
  max_uses integer NOT NULL DEFAULT 1 CHECK (max_uses BETWEEN 1 AND 100),
  uses_count integer NOT NULL DEFAULT 0 CHECK (uses_count >= 0 AND uses_count <= max_uses),
  expires_at timestamptz NOT NULL,
  invited_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz,
  CHECK ((kind = 'email') = (target_email IS NOT NULL)),
  CHECK (kind <> 'email' OR max_uses = 1)
);

CREATE INDEX project_invitations_project_idx
  ON project_assistant.project_invitations(project_id, created_at DESC, id);

REVOKE ALL ON project_assistant.project_invitations FROM PUBLIC;
ALTER TABLE project_assistant.project_invitations ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_read ON project_assistant.project_invitations FOR SELECT USING (true);
CREATE POLICY service_insert ON project_assistant.project_invitations FOR INSERT WITH CHECK (true);
CREATE POLICY service_update ON project_assistant.project_invitations FOR UPDATE USING (true) WITH CHECK (true);

CREATE INDEX execution_hosts_project_subject_idx
  ON project_assistant.execution_hosts(project_id, subject)
  WHERE NOT revoked;

ALTER TABLE project_assistant.execution_runs
  ADD COLUMN revocation_reason text CHECK (revocation_reason IN ('member-revoked', 'room-access-revoked', 'project-archived', 'host-revoked', 'run-cancelled')),
  ADD COLUMN revoked_at timestamptz,
  ADD COLUMN revoked_context_digest text,
  ADD COLUMN revocation_delivered_at timestamptz,
  ADD COLUMN revocation_stopped_at timestamptz;

CREATE INDEX execution_runs_revoked_digest_idx
  ON project_assistant.execution_runs(revoked_context_digest)
  WHERE revoked_context_digest IS NOT NULL;

DO $$
DECLARE
  constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'project_assistant.room_cli_stages'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ~ '\mphase\M'
  LOOP
    EXECUTE format('ALTER TABLE project_assistant.room_cli_stages DROP CONSTRAINT %I', constraint_name);
  END LOOP;
END $$;

ALTER TABLE project_assistant.room_cli_stages
  ADD CONSTRAINT room_cli_stages_phase_check
    CHECK (phase IN ('queued', 'claimed', 'running', 'complete', 'failed', 'retired', 'revoked')),
  ADD COLUMN revocation_reason text CHECK (revocation_reason IN ('member-revoked', 'room-access-revoked', 'project-archived', 'host-revoked', 'run-cancelled')),
  ADD COLUMN revoked_at timestamptz,
  ADD COLUMN revoked_digest text,
  ADD COLUMN revocation_delivered_at timestamptz,
  ADD COLUMN revocation_stopped_at timestamptz;

CREATE INDEX room_cli_stages_revoked_digest_idx
  ON project_assistant.room_cli_stages(revoked_digest)
  WHERE revoked_digest IS NOT NULL;

CREATE OR REPLACE FUNCTION project_assistant.check_room_cli_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  turn_row record;
  requested_host_id uuid;
BEGIN
  SELECT t.id, t.project_id, t.conversation_id, t.requested_by, t.room_cli, p.status AS project_status
  INTO turn_row
  FROM project_assistant.turns t
  JOIN project_assistant.projects p ON p.id = t.project_id
  WHERE t.id = NEW.turn_id;

  IF NOT FOUND OR turn_row.room_cli IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.room_cli_authorizer IS DISTINCT FROM turn_row.requested_by THEN
    RAISE EXCEPTION 'Room CLI attempt requires requester authorization' USING ERRCODE = '23514';
  END IF;

  IF turn_row.project_status <> 'active' THEN
    RAISE EXCEPTION 'Room CLI attempt requires active project' USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM project_assistant.visible_room_members m
    WHERE m.project_id = turn_row.project_id
      AND m.conversation_id = turn_row.conversation_id
      AND m.subject = turn_row.requested_by
  ) THEN
    RAISE EXCEPTION 'Room CLI attempt requires visible room membership' USING ERRCODE = '23514';
  END IF;

  IF (turn_row.room_cli->>'hostId') IS NOT NULL THEN
    requested_host_id := (turn_row.room_cli->>'hostId')::uuid;
    IF NOT EXISTS (
      SELECT 1
      FROM project_assistant.execution_hosts h
      WHERE h.id = requested_host_id
        AND h.project_id = turn_row.project_id
        AND h.subject = turn_row.requested_by
        AND NOT h.revoked
    ) THEN
      RAISE EXCEPTION 'Room CLI host must belong to requester and not be revoked' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION project_assistant.check_room_cli_stage_host() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM project_assistant.turns t
    JOIN project_assistant.projects p ON p.id = t.project_id
    JOIN project_assistant.visible_room_members m
      ON m.project_id = t.project_id
     AND m.conversation_id = t.conversation_id
     AND m.subject = t.requested_by
    JOIN project_assistant.execution_hosts h
      ON h.id = NEW.host_id
     AND h.project_id = t.project_id
     AND h.subject = t.requested_by
     AND NOT h.revoked
    WHERE t.id = NEW.turn_id
      AND p.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Room CLI stage requires active project, room membership, and unrevoked requester host' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER check_room_cli_stage_host
  BEFORE INSERT OR UPDATE OF host_id ON project_assistant.room_cli_stages
  FOR EACH ROW
  EXECUTE FUNCTION project_assistant.check_room_cli_stage_host();

CREATE OR REPLACE FUNCTION project_assistant.check_execution_run_host() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM project_assistant.projects p
    JOIN project_assistant.execution_hosts h
      ON h.id = NEW.host_id
     AND h.project_id = NEW.project_id
     AND h.subject = NEW.actor
     AND NOT h.revoked
    WHERE p.id = NEW.project_id
      AND p.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Execution run requires active project and unrevoked actor host' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER check_execution_run_host
  BEFORE INSERT OR UPDATE OF host_id ON project_assistant.execution_runs
  FOR EACH ROW
  EXECUTE FUNCTION project_assistant.check_execution_run_host();

CREATE OR REPLACE FUNCTION project_assistant.revoke_active_executions(
  p_reason text,
  p_project_id uuid,
  p_subject uuid DEFAULT NULL,
  p_conversation_id uuid DEFAULT NULL,
  p_host_id uuid DEFAULT NULL
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  err_code text;
  err_message text;
  run_rec record;
  stage_rec record;
  turn_rec record;
  next_seq bigint;
BEGIN
  err_code := CASE p_reason
    WHEN 'member-revoked' THEN 'forbidden'
    WHEN 'room-access-revoked' THEN 'room-access-revoked'
    WHEN 'project-archived' THEN 'project-archived'
    WHEN 'host-revoked' THEN 'host-revoked'
    ELSE 'run-revoked'
  END;
  err_message := CASE p_reason
    WHEN 'member-revoked' THEN 'Project membership revoked'
    WHEN 'room-access-revoked' THEN 'Room access revoked'
    WHEN 'project-archived' THEN 'Project archived'
    WHEN 'host-revoked' THEN 'Execution host revoked'
    ELSE 'Execution run cancelled'
  END;

  IF p_host_id IS NULL THEN
    UPDATE project_assistant.execution_context_grants g
    SET expires_at = clock_timestamp() - interval '1 millisecond'
    FROM project_assistant.plans pl
    WHERE pl.id = g.plan_id
      AND pl.project_id = p_project_id
      AND (p_subject IS NULL OR g.subject = p_subject)
      AND (
        p_conversation_id IS NULL OR EXISTS (
          SELECT 1
          FROM project_assistant.plan_versions pv
          LEFT JOIN project_assistant.plan_work w ON w.plan_id = pv.plan_id
          JOIN project_assistant.generation_attempts ga ON ga.id = pv.attempt_id
          JOIN project_assistant.turns t ON t.id = ga.turn_id
          WHERE pv.plan_id = pl.id
            AND pv.version = COALESCE(w.version, pl.current_version)
            AND t.conversation_id = p_conversation_id
        )
      )
      AND g.expires_at > clock_timestamp() - interval '1 millisecond';
  END IF;

  FOR run_rec IN
    UPDATE project_assistant.execution_runs r
    SET revoked_context_digest = COALESCE(r.context_digest, r.revoked_context_digest),
        context_digest = NULL,
        verdict = 'unverifiable',
        revoked_at = COALESCE(r.revoked_at, clock_timestamp()),
        revocation_reason = COALESCE(r.revocation_reason, p_reason),
        evidence = CASE WHEN r.phase = 'queued' THEN err_message ELSE r.evidence END,
        -- A queued run never reached a host, so there is nothing to stop locally.
        revocation_stopped_at = CASE WHEN r.phase = 'queued' THEN clock_timestamp() ELSE r.revocation_stopped_at END,
        phase = CASE WHEN r.phase = 'queued' THEN 'failed' ELSE r.phase END
    WHERE r.project_id = p_project_id
      AND r.phase IN ('queued', 'claimed', 'running')
      AND (
        p_subject IS NULL
        OR r.actor = p_subject
        OR EXISTS (
          SELECT 1 FROM project_assistant.execution_hosts h
          WHERE h.id = r.host_id AND h.subject = p_subject
        )
      )
      AND (p_host_id IS NULL OR r.host_id = p_host_id)
      AND (
        p_conversation_id IS NULL OR EXISTS (
          SELECT 1
          FROM project_assistant.plans pl
          LEFT JOIN project_assistant.plan_work w ON w.plan_id = pl.id
          JOIN project_assistant.plan_versions pv
            ON pv.plan_id = pl.id AND pv.version = COALESCE(w.version, pl.current_version)
          JOIN project_assistant.generation_attempts ga ON ga.id = pv.attempt_id
          JOIN project_assistant.turns t ON t.id = ga.turn_id
          WHERE pl.id = r.plan_id AND t.conversation_id = p_conversation_id
        )
      )
    RETURNING r.id, r.host_id
  LOOP
    PERFORM pg_notify(
      'orca_execution_revocation',
      json_build_object(
        'kind', 'execution-run',
        'runId', run_rec.id,
        'hostId', run_rec.host_id,
        'projectId', p_project_id,
        'reason', p_reason
      )::text
    );
  END LOOP;

  FOR stage_rec IN
    UPDATE project_assistant.room_cli_stages r
    SET revoked_digest = COALESCE(r.digest, r.revoked_digest),
        digest = NULL,
        phase = 'revoked',
        revoked_at = COALESCE(r.revoked_at, clock_timestamp()),
        revocation_reason = COALESCE(r.revocation_reason, p_reason),
        revocation_stopped_at = CASE WHEN r.phase = 'queued' THEN clock_timestamp() ELSE r.revocation_stopped_at END,
        answer = COALESCE(r.answer, err_message)
    FROM project_assistant.turns t
    WHERE t.id = r.turn_id
      AND t.project_id = p_project_id
      AND r.phase IN ('queued', 'claimed', 'running')
      AND (p_subject IS NULL OR t.requested_by = p_subject)
      AND (p_conversation_id IS NULL OR t.conversation_id = p_conversation_id)
      AND (p_host_id IS NULL OR r.host_id = p_host_id)
    RETURNING r.id, r.turn_id, r.host_id
  LOOP
    PERFORM pg_notify('orca_room_stage', stage_rec.id::text);
    PERFORM pg_notify(
      'orca_execution_revocation',
      json_build_object(
        'kind', 'room-cli-stage',
        'stageId', stage_rec.id,
        'turnId', stage_rec.turn_id,
        'hostId', stage_rec.host_id,
        'projectId', p_project_id,
        'reason', p_reason
      )::text
    );
  END LOOP;

  IF p_host_id IS NOT NULL THEN
    PERFORM pg_notify(
      'orca_execution_revocation',
      json_build_object(
        'kind', 'host',
        'hostId', p_host_id,
        'projectId', p_project_id,
        'reason', p_reason
      )::text
    );
  END IF;

  FOR turn_rec IN
    SELECT t.id AS turn_id, t.current_attempt_id AS attempt_id
    FROM project_assistant.turns t
    WHERE t.project_id = p_project_id
      AND t.active
      AND t.room_cli IS NOT NULL
      AND (p_subject IS NULL OR t.requested_by = p_subject)
      AND (p_conversation_id IS NULL OR t.conversation_id = p_conversation_id)
      AND (
        p_host_id IS NULL
        OR (t.room_cli->>'hostId') = p_host_id::text
        OR EXISTS (
          SELECT 1
          FROM project_assistant.room_cli_stages r
          WHERE r.turn_id = t.id
            AND r.host_id = p_host_id
            AND r.revoked_at IS NOT NULL
        )
      )
    FOR UPDATE OF t
  LOOP
    UPDATE project_assistant.generation_attempts
    SET state = jsonb_build_object(
      'kind', 'failed',
      'error', jsonb_build_object('code', err_code, 'message', err_message, 'retryable', false)
    )
    WHERE id = turn_rec.attempt_id
      AND state->>'kind' IN ('queued', 'extracting', 'streaming');

    IF FOUND THEN
      UPDATE project_assistant.turns
      SET active = false,
          next_event_sequence = next_event_sequence + 1
      WHERE id = turn_rec.turn_id
      RETURNING next_event_sequence - 1 INTO next_seq;

      INSERT INTO project_assistant.turn_events(turn_id, attempt_id, sequence, event)
      VALUES (
        turn_rec.turn_id,
        turn_rec.attempt_id,
        next_seq,
        jsonb_build_object(
          'kind', 'state',
          'state', jsonb_build_object(
            'kind', 'failed',
            'error', jsonb_build_object('code', err_code, 'message', err_message, 'retryable', false)
          )
        )
      );
    END IF;
  END LOOP;
END;
$$;

-- Every eviction path also revokes the member's host tokens so re-joining requires re-pairing.
CREATE OR REPLACE FUNCTION project_assistant.on_member_revoked_executions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'active' THEN
      PERFORM project_assistant.revoke_active_executions('member-revoked', OLD.project_id, OLD.subject, NULL, NULL);
    END IF;
    UPDATE project_assistant.execution_hosts SET revoked = true
    WHERE project_id = OLD.project_id AND subject = OLD.subject AND NOT revoked;
    RETURN OLD;
  END IF;
  IF NEW.status = 'revoked' AND OLD.status IS DISTINCT FROM NEW.status THEN
    PERFORM project_assistant.revoke_active_executions('member-revoked', NEW.project_id, NEW.subject, NULL, NULL);
    UPDATE project_assistant.execution_hosts SET revoked = true
    WHERE project_id = NEW.project_id AND subject = NEW.subject AND NOT revoked;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER revoke_active_executions_on_member_update
  AFTER UPDATE OF status ON project_assistant.project_members
  FOR EACH ROW
  WHEN (NEW.status = 'revoked' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION project_assistant.on_member_revoked_executions();

CREATE TRIGGER revoke_active_executions_on_member_delete
  AFTER DELETE ON project_assistant.project_members
  FOR EACH ROW
  EXECUTE FUNCTION project_assistant.on_member_revoked_executions();

CREATE OR REPLACE FUNCTION project_assistant.on_room_access_revoked_executions() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  cp_row record;
BEGIN
  SELECT cp.project_id, cp.conversation_id, cp.subject, pm.status AS member_status
  INTO cp_row
  FROM project_assistant.conversation_participants cp
  LEFT JOIN project_assistant.project_members pm
    ON pm.project_id = cp.project_id AND pm.subject = cp.subject
  WHERE cp.id = NEW.participant_id AND cp.kind = 'user';

  IF FOUND AND cp_row.member_status = 'active' THEN
    PERFORM project_assistant.revoke_active_executions(
      'room-access-revoked',
      cp_row.project_id,
      cp_row.subject,
      cp_row.conversation_id,
      NULL
    );
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER revoke_active_executions_on_room_access
  AFTER INSERT OR UPDATE OF granted ON project_assistant.private_room_access
  FOR EACH ROW
  WHEN (NOT NEW.granted)
  EXECUTE FUNCTION project_assistant.on_room_access_revoked_executions();

CREATE OR REPLACE FUNCTION project_assistant.on_room_participant_deleted_executions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.kind = 'user' AND OLD.subject IS NOT NULL THEN
    PERFORM project_assistant.revoke_active_executions(
      'room-access-revoked',
      OLD.project_id,
      OLD.subject,
      OLD.conversation_id,
      NULL
    );
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER revoke_active_executions_on_participant_delete
  AFTER DELETE ON project_assistant.conversation_participants
  FOR EACH ROW
  EXECUTE FUNCTION project_assistant.on_room_participant_deleted_executions();

CREATE OR REPLACE FUNCTION project_assistant.on_project_archived_executions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM project_assistant.revoke_active_executions('project-archived', NEW.id, NULL, NULL, NULL);
  RETURN NEW;
END;
$$;

CREATE TRIGGER revoke_active_executions_on_project_archive
  AFTER UPDATE OF status ON project_assistant.projects
  FOR EACH ROW
  WHEN (NEW.status = 'archived' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION project_assistant.on_project_archived_executions();

CREATE OR REPLACE FUNCTION project_assistant.on_host_revoked_executions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM project_assistant.revoke_active_executions('host-revoked', NEW.project_id, NULL, NULL, NEW.id);
  RETURN NEW;
END;
$$;

CREATE TRIGGER revoke_active_executions_on_host_revoke
  AFTER UPDATE OF revoked ON project_assistant.execution_hosts
  FOR EACH ROW
  WHEN (NEW.revoked AND OLD.revoked IS DISTINCT FROM NEW.revoked)
  EXECUTE FUNCTION project_assistant.on_host_revoked_executions();

CREATE OR REPLACE FUNCTION project_assistant.retire_room_cli_stages() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  stage_rec record;
BEGIN
  FOR stage_rec IN
    UPDATE project_assistant.room_cli_stages
    SET phase = 'retired',
        revocation_reason = 'run-cancelled',
        revoked_at = COALESCE(revoked_at, clock_timestamp()),
        revocation_stopped_at = CASE WHEN phase = 'queued' THEN clock_timestamp() ELSE revocation_stopped_at END,
        revoked_digest = COALESCE(revoked_digest, digest),
        digest = NULL
    WHERE turn_id = NEW.id
      AND phase IN ('queued', 'claimed', 'running')
    RETURNING id, host_id
  LOOP
    PERFORM pg_notify('orca_room_stage', stage_rec.id::text);
    PERFORM pg_notify(
      'orca_execution_revocation',
      json_build_object(
        'kind', 'room-cli-stage',
        'stageId', stage_rec.id,
        'turnId', NEW.id,
        'hostId', stage_rec.host_id,
        'projectId', NEW.project_id,
        'reason', 'run-cancelled'
      )::text
    );
  END LOOP;
  RETURN NEW;
END;
$$;
