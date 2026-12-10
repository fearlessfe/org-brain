-- Phase 3b: Retire legacy room_cli_stages / room_cli_runs and projects.repositories text[].
-- All room local execution now converges onto local_agent_dispatches / local_dispatch_attempts,
-- and project repositories are stored exclusively in projects.repository_items JSONB.
-- This migration only replaces revoke_active_executions. The legacy room_cli_stages / room_cli_runs
-- tables, their triggers/functions, and projects.repositories with sync_project_repository_items
-- are intentionally kept: DROP them in a later release, once every deployment has upgraded past
-- this version (a same-release DROP is irreversible on databases still mid-upgrade).

-- 1. Replace revoke_active_executions so it no longer references room_cli_stages.
CREATE OR REPLACE FUNCTION project_assistant.revoke_active_executions(
  p_reason text,
  p_project_id uuid,
  p_subject uuid DEFAULT NULL,
  p_conversation_id uuid DEFAULT NULL,
  p_host_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  err_code text;
  err_message text;
  run_rec record;
  disp_rec record;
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
        revoked_at = COALESCE(r.revoked_at, clock_timestamp()),
        revocation_reason = COALESCE(r.revocation_reason, p_reason),
        revocation_stopped_at = CASE WHEN r.phase = 'queued' THEN clock_timestamp() ELSE r.revocation_stopped_at END,
        phase = CASE WHEN r.phase = 'queued' THEN 'failed' ELSE r.phase END,
        verdict = 'unverifiable',
        evidence = CASE WHEN r.phase = 'queued' THEN COALESCE(r.evidence, err_message) ELSE r.evidence END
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

  FOR disp_rec IN
    UPDATE project_assistant.local_agent_dispatches d
    SET revoked_at = COALESCE(d.revoked_at, clock_timestamp()),
        revocation_reason = COALESCE(d.revocation_reason, p_reason),
        error_code = COALESCE(d.error_code, err_code),
        error_message = COALESCE(d.error_message, err_message),
        revocation_stopped_at = CASE
          WHEN d.status IN ('awaiting-confirmation', 'queued') THEN COALESCE(d.revocation_stopped_at, clock_timestamp())
          ELSE d.revocation_stopped_at
        END,
        status = CASE
          WHEN d.status IN ('awaiting-confirmation', 'queued') THEN 'revoked'
          ELSE 'revoking'
        END,
        updated_at = clock_timestamp()
    WHERE d.project_id = p_project_id
      AND d.status IN (
        'awaiting-confirmation',
        'queued',
        'claimed',
        'starting',
        'running',
        'awaiting-approval',
        'awaiting-input',
        'recovery-pending'
      )
      AND (p_subject IS NULL OR d.requested_by = p_subject)
      AND (p_conversation_id IS NULL OR d.conversation_id = p_conversation_id)
      AND (p_host_id IS NULL OR d.host_id = p_host_id)
    RETURNING d.id, d.host_id, d.status
  LOOP
    UPDATE project_assistant.local_dispatch_attempts a
    SET revoked_context_digest = COALESCE(a.context_digest, a.revoked_context_digest),
        context_digest = NULL,
        lease_expires_at = NULL,
        revoked_at = COALESCE(a.revoked_at, clock_timestamp()),
        revocation_stopped_at = CASE
          WHEN a.status = 'queued' THEN COALESCE(a.revocation_stopped_at, clock_timestamp())
          ELSE a.revocation_stopped_at
        END,
        status = CASE
          WHEN a.status = 'queued' THEN 'revoked'
          ELSE 'revoking'
        END,
        error_code = COALESCE(a.error_code, err_code),
        error_message = COALESCE(a.error_message, err_message),
        updated_at = clock_timestamp()
    WHERE a.dispatch_id = disp_rec.id
      AND a.status IN (
        'queued',
        'claimed',
        'starting',
        'running',
        'awaiting-approval',
        'awaiting-input',
        'recovery-pending'
      );

    PERFORM pg_notify(
      'orca_local_dispatch',
      json_build_object(
        'kind', 'revoked',
        'dispatchId', disp_rec.id,
        'hostId', disp_rec.host_id,
        'projectId', p_project_id,
        'reason', p_reason
      )::text
    );
    PERFORM pg_notify(
      'orca_execution_revocation',
      json_build_object(
        'kind', 'local-dispatch',
        'dispatchId', disp_rec.id,
        'hostId', disp_rec.host_id,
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
      AND (p_host_id IS NULL OR (t.room_cli->>'hostId') = p_host_id::text)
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
