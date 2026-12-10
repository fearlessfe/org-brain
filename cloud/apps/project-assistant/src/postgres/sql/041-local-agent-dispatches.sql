ALTER TABLE project_assistant.turns
  ADD COLUMN local_execution_grant jsonb;

CREATE TABLE project_assistant.local_agent_dispatches (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES project_assistant.projects(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES project_assistant.conversations(id) ON DELETE CASCADE,
  turn_id uuid REFERENCES project_assistant.turns(id) ON DELETE SET NULL,
  generation_attempt_id uuid REFERENCES project_assistant.generation_attempts(id) ON DELETE SET NULL,
  tool_call_id text CHECK (tool_call_id IS NULL OR char_length(tool_call_id) BETWEEN 1 AND 256),
  requested_by uuid NOT NULL,
  confirmed_by uuid,
  shared_by uuid,
  host_id uuid NOT NULL REFERENCES project_assistant.execution_hosts(id) ON DELETE CASCADE,
  action text NOT NULL CHECK (action IN ('inspect', 'modify')),
  execution_policy text NOT NULL CHECK (execution_policy IN ('read-only', 'workspace-write')),
  preferred_agent text NOT NULL CHECK (preferred_agent IN ('auto', 'codex', 'claude', 'kimi', 'pi')),
  resolved_agent text CHECK (resolved_agent IS NULL OR resolved_agent IN ('codex', 'claude', 'kimi', 'pi')),
  repository_ids uuid[] NOT NULL CHECK (cardinality(repository_ids) = 1),
  repository_keys jsonb NOT NULL CHECK (jsonb_typeof(repository_keys) = 'array'),
  task_title text NOT NULL CHECK (char_length(btrim(task_title)) BETWEEN 1 AND 200),
  task_prompt text NOT NULL CHECK (char_length(btrim(task_prompt)) BETWEEN 1 AND 16000),
  uses_shared_room_context boolean NOT NULL DEFAULT false,
  compound_modify_after_inspect boolean NOT NULL DEFAULT false,
  inspect_source_dispatch_id uuid REFERENCES project_assistant.local_agent_dispatches(id) ON DELETE SET NULL,
  follow_up_modify_dispatch_id uuid REFERENCES project_assistant.local_agent_dispatches(id) ON DELETE SET NULL,
  git_delivery text NOT NULL DEFAULT 'local-worktree-only' CHECK (git_delivery = 'local-worktree-only'),
  result_visibility text NOT NULL DEFAULT 'requester-only' CHECK (result_visibility IN ('requester-only', 'shared-room')),
  proposal_hash text NOT NULL CHECK (proposal_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL CHECK (
    status IN (
      'awaiting-confirmation',
      'queued',
      'claimed',
      'starting',
      'running',
      'awaiting-approval',
      'awaiting-input',
      'recovery-pending',
      'revoking',
      'cancelling',
      'completed',
      'failed',
      'cancelled',
      'revoked'
    )
  ),
  active_attempt_number integer NOT NULL DEFAULT 0 CHECK (active_attempt_number >= 0),
  active_attempt_id uuid,
  branch_name text CHECK (branch_name IS NULL OR char_length(branch_name) <= 256),
  worktree_name text CHECK (worktree_name IS NULL OR char_length(worktree_name) <= 256),
  stage_label text CHECK (stage_label IS NULL OR char_length(stage_label) <= 240),
  summary_text text CHECK (summary_text IS NULL OR char_length(summary_text) <= 16000),
  result_digest text CHECK (result_digest IS NULL OR result_digest ~ '^[0-9a-f]{64}$'),
  diff_stats jsonb,
  error_code text,
  error_message text CHECK (error_message IS NULL OR char_length(error_message) <= 1000),
  revoked_at timestamptz,
  revocation_reason text CHECK (
    revocation_reason IS NULL OR revocation_reason IN (
      'member-revoked',
      'room-access-revoked',
      'project-archived',
      'host-revoked',
      'run-cancelled'
    )
  ),
  revocation_delivered_at timestamptz,
  revocation_stopped_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT local_agent_dispatches_policy_match CHECK (
    (action = 'inspect' AND execution_policy = 'read-only')
    OR (action = 'modify' AND execution_policy = 'workspace-write')
  ),
  CONSTRAINT local_agent_dispatches_confirmed_by_requester CHECK (
    confirmed_by IS NULL OR confirmed_by = requested_by
  ),
  CONSTRAINT local_agent_dispatches_shared_by_requester CHECK (
    shared_by IS NULL OR shared_by = requested_by
  )
);

CREATE UNIQUE INDEX local_agent_dispatches_attempt_tool_call_uidx
  ON project_assistant.local_agent_dispatches(generation_attempt_id, tool_call_id)
  WHERE tool_call_id IS NOT NULL;

CREATE INDEX local_agent_dispatches_host_status_idx
  ON project_assistant.local_agent_dispatches(host_id, status, created_at);

CREATE INDEX local_agent_dispatches_conversation_idx
  ON project_assistant.local_agent_dispatches(project_id, conversation_id, created_at);

REVOKE ALL ON project_assistant.local_agent_dispatches FROM PUBLIC;
ALTER TABLE project_assistant.local_agent_dispatches ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_read ON project_assistant.local_agent_dispatches FOR SELECT USING (true);
CREATE POLICY service_insert ON project_assistant.local_agent_dispatches FOR INSERT WITH CHECK (true);
CREATE POLICY service_update ON project_assistant.local_agent_dispatches FOR UPDATE USING (true) WITH CHECK (true);

CREATE TABLE project_assistant.local_dispatch_attempts (
  id uuid PRIMARY KEY,
  dispatch_id uuid NOT NULL REFERENCES project_assistant.local_agent_dispatches(id) ON DELETE CASCADE,
  attempt_number integer NOT NULL CHECK (attempt_number >= 1),
  host_id uuid NOT NULL REFERENCES project_assistant.execution_hosts(id) ON DELETE CASCADE,
  client_request_id uuid,
  claim_epoch integer NOT NULL DEFAULT 0 CHECK (claim_epoch >= 0),
  lease_expires_at timestamptz,
  context_digest text,
  revoked_context_digest text,
  status text NOT NULL CHECK (
    status IN (
      'queued',
      'claimed',
      'starting',
      'running',
      'awaiting-approval',
      'awaiting-input',
      'recovery-pending',
      'revoking',
      'cancelling',
      'completed',
      'failed',
      'cancelled',
      'revoked'
    )
  ),
  resolved_agent text CHECK (resolved_agent IS NULL OR resolved_agent IN ('codex', 'claude', 'kimi', 'pi')),
  branch_name text CHECK (branch_name IS NULL OR char_length(branch_name) <= 256),
  worktree_name text CHECK (worktree_name IS NULL OR char_length(worktree_name) <= 256),
  stage_label text CHECK (stage_label IS NULL OR char_length(stage_label) <= 240),
  summary_text text CHECK (summary_text IS NULL OR char_length(summary_text) <= 16000),
  error_code text,
  error_message text CHECK (error_message IS NULL OR char_length(error_message) <= 1000),
  revoked_at timestamptz,
  revocation_stopped_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (dispatch_id, attempt_number)
);

CREATE UNIQUE INDEX local_dispatch_attempts_client_request_uidx
  ON project_assistant.local_dispatch_attempts(dispatch_id, client_request_id)
  WHERE client_request_id IS NOT NULL;

CREATE INDEX local_dispatch_attempts_host_status_idx
  ON project_assistant.local_dispatch_attempts(host_id, status, lease_expires_at);

CREATE INDEX local_dispatch_attempts_context_digest_idx
  ON project_assistant.local_dispatch_attempts(context_digest)
  WHERE context_digest IS NOT NULL;

CREATE INDEX local_dispatch_attempts_revoked_digest_idx
  ON project_assistant.local_dispatch_attempts(revoked_context_digest)
  WHERE revoked_context_digest IS NOT NULL;

REVOKE ALL ON project_assistant.local_dispatch_attempts FROM PUBLIC;
ALTER TABLE project_assistant.local_dispatch_attempts ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_read ON project_assistant.local_dispatch_attempts FOR SELECT USING (true);
CREATE POLICY service_insert ON project_assistant.local_dispatch_attempts FOR INSERT WITH CHECK (true);
CREATE POLICY service_update ON project_assistant.local_dispatch_attempts FOR UPDATE USING (true) WITH CHECK (true);

CREATE TABLE project_assistant.local_dispatch_audit_events (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES project_assistant.projects(id) ON DELETE CASCADE,
  dispatch_id uuid NOT NULL REFERENCES project_assistant.local_agent_dispatches(id) ON DELETE CASCADE,
  actor_subject uuid,
  action text NOT NULL CHECK (
    action IN (
      'created',
      'confirmed',
      'cancelled',
      'retried',
      'shared',
      'follow-up-proposed',
      'claimed',
      'reconciled',
      'completed',
      'failed',
      'revoked',
      'stop-acked'
    )
  ),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX local_dispatch_audit_events_dispatch_idx
  ON project_assistant.local_dispatch_audit_events(dispatch_id, created_at);

REVOKE ALL ON project_assistant.local_dispatch_audit_events FROM PUBLIC;
ALTER TABLE project_assistant.local_dispatch_audit_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_read ON project_assistant.local_dispatch_audit_events FOR SELECT USING (true);
CREATE POLICY service_insert ON project_assistant.local_dispatch_audit_events FOR INSERT WITH CHECK (true);
CREATE POLICY service_update ON project_assistant.local_dispatch_audit_events FOR UPDATE USING (true) WITH CHECK (true);

CREATE OR REPLACE FUNCTION project_assistant.check_local_agent_dispatch_invariants() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  host_project uuid;
  host_subject uuid;
  host_revoked boolean;
  proj_status text;
  room_visible boolean;
BEGIN
  SELECT h.project_id, h.subject, h.revoked
    INTO host_project, host_subject, host_revoked
  FROM project_assistant.execution_hosts h
  WHERE h.id = NEW.host_id;

  IF host_project IS NULL OR host_project <> NEW.project_id THEN
    RAISE EXCEPTION 'local_agent_dispatch host does not belong to project';
  END IF;
  IF host_subject <> NEW.requested_by THEN
    RAISE EXCEPTION 'local_agent_dispatch host subject must equal requested_by';
  END IF;

  IF TG_OP = 'INSERT' OR (OLD.status = 'awaiting-confirmation' AND NEW.status = 'queued') THEN
    SELECT p.status INTO proj_status
    FROM project_assistant.projects p
    WHERE p.id = NEW.project_id;

    IF proj_status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'local_agent_dispatch requires an active project';
    END IF;
    IF host_revoked THEN
      RAISE EXCEPTION 'local_agent_dispatch cannot target a revoked host';
    END IF;

    SELECT EXISTS (
      SELECT 1 FROM project_assistant.visible_room_members m
      WHERE m.project_id = NEW.project_id
        AND m.conversation_id = NEW.conversation_id
        AND m.subject = NEW.requested_by
    ) INTO room_visible;

    IF NOT room_visible THEN
      RAISE EXCEPTION 'local_agent_dispatch requester must be a visible room member';
    END IF;
  END IF;

  IF OLD IS NOT NULL AND OLD.status = 'awaiting-confirmation' AND NEW.status = 'queued' THEN
    IF NEW.confirmed_by IS NULL OR NEW.confirmed_by <> NEW.requested_by THEN
      RAISE EXCEPTION 'local_agent_dispatch confirmation must be stamped by requested_by';
    END IF;
  END IF;

  IF NEW.status = 'queued' AND NEW.confirmed_by IS NULL
     AND (NEW.action = 'modify' OR NEW.uses_shared_room_context) THEN
    RAISE EXCEPTION 'local_agent_dispatch requires requester confirmation before queuing';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER check_local_agent_dispatch_invariants_trg
  BEFORE INSERT OR UPDATE ON project_assistant.local_agent_dispatches
  FOR EACH ROW
  EXECUTE FUNCTION project_assistant.check_local_agent_dispatch_invariants();
