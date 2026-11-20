CREATE TABLE project_assistant.execution_hosts (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES project_assistant.projects(id),
  subject uuid NOT NULL,
  label text NOT NULL,
  digest text NOT NULL UNIQUE,
  worker_id uuid,
  expires_at timestamptz NOT NULL,
  revoked boolean NOT NULL DEFAULT false,
  last_seen timestamptz,
  UNIQUE(project_id,id)
);
CREATE TABLE project_assistant.execution_runs (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  plan_id uuid NOT NULL,
  attempt integer NOT NULL,
  host_id uuid NOT NULL,
  agent text NOT NULL CHECK (agent IN ('codex','claude','kimi')),
  actor uuid NOT NULL,
  phase text NOT NULL CHECK (phase IN ('queued','claimed','running','submitted','failed')),
  verdict text NOT NULL DEFAULT 'unverifiable' CHECK(verdict IN ('live','unverifiable','exited')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_observed timestamptz,
  context_digest text UNIQUE,
  artifact text,
  evidence text,
  submission_revision integer,
  FOREIGN KEY (project_id,host_id) REFERENCES project_assistant.execution_hosts(project_id,id),
  FOREIGN KEY (plan_id,attempt) REFERENCES project_assistant.plan_work_events(plan_id,revision),
  FOREIGN KEY (plan_id,submission_revision) REFERENCES project_assistant.plan_work_events(plan_id,revision)
);
CREATE UNIQUE INDEX execution_run_per_attempt ON project_assistant.execution_runs(plan_id,attempt) WHERE phase <> 'failed';
CREATE INDEX execution_host_queue ON project_assistant.execution_runs(host_id,created_at) WHERE phase IN ('queued','claimed','running');
DO $$ DECLARE relation text; BEGIN
  FOREACH relation IN ARRAY ARRAY['execution_hosts','execution_runs'] LOOP
    EXECUTE format('REVOKE ALL ON project_assistant.%I FROM PUBLIC',relation);
    EXECUTE format('ALTER TABLE project_assistant.%I ENABLE ROW LEVEL SECURITY',relation);
    EXECUTE format('CREATE POLICY service_read ON project_assistant.%I FOR SELECT USING(true)',relation);
    EXECUTE format('CREATE POLICY service_append ON project_assistant.%I FOR INSERT WITH CHECK(true)',relation);
    EXECUTE format('CREATE POLICY service_update ON project_assistant.%I FOR UPDATE USING(true) WITH CHECK(true)',relation);
  END LOOP;
END $$;
