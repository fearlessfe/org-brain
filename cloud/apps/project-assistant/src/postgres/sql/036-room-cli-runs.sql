ALTER TABLE project_assistant.execution_hosts ADD COLUMN room_agents text[];
CREATE TABLE project_assistant.room_cli_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_id uuid NOT NULL UNIQUE REFERENCES project_assistant.context_snapshots(id),
  host_id uuid NOT NULL REFERENCES project_assistant.execution_hosts(id),
  stages jsonb NOT NULL,
  phase text NOT NULL DEFAULT 'queued' CHECK (phase IN ('queued','running','complete','failed')),
  digest text UNIQUE,
  progress text NOT NULL DEFAULT '',
  answer text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX room_cli_host_queue ON project_assistant.room_cli_runs(host_id,created_at) WHERE phase IN ('queued','running');
ALTER TABLE project_assistant.room_cli_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON project_assistant.room_cli_runs FROM PUBLIC;
CREATE POLICY service_read ON project_assistant.room_cli_runs FOR SELECT USING(true);
CREATE POLICY service_append ON project_assistant.room_cli_runs FOR INSERT WITH CHECK(true);
CREATE POLICY service_update ON project_assistant.room_cli_runs FOR UPDATE USING(true) WITH CHECK(true);
