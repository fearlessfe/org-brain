CREATE TABLE project_assistant.execution_context_grants (
  plan_id uuid PRIMARY KEY,
  revision integer NOT NULL,
  digest text NOT NULL UNIQUE,
  subject uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (plan_id,revision) REFERENCES project_assistant.plan_work_events(plan_id,revision)
);
ALTER TABLE project_assistant.execution_context_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON project_assistant.execution_context_grants FROM PUBLIC;
CREATE POLICY service_read ON project_assistant.execution_context_grants FOR SELECT USING (true);
CREATE POLICY service_insert ON project_assistant.execution_context_grants FOR INSERT WITH CHECK (true);
CREATE POLICY service_update ON project_assistant.execution_context_grants FOR UPDATE USING (true) WITH CHECK (true);
