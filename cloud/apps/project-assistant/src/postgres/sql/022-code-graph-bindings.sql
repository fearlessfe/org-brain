CREATE TABLE project_assistant.code_graph_bindings (
  project_id uuid NOT NULL REFERENCES project_assistant.tencent_proxy_workspaces(project_id),
  repository_url text NOT NULL,
  branch text NOT NULL,
  requested_by uuid NOT NULL,
  graph_id text,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','indexing','assigned','failed')),
  failure text CHECK (failure IN ('repository-index-failed','hub-unavailable-or-denied')),
  attempts integer NOT NULL DEFAULT 0,
  next_check timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id,repository_url,branch)
);
CREATE INDEX code_graph_work ON project_assistant.code_graph_bindings(next_check)
  WHERE state IN ('queued','indexing');
ALTER TABLE project_assistant.code_graph_bindings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON project_assistant.code_graph_bindings FROM PUBLIC;
CREATE POLICY service_read ON project_assistant.code_graph_bindings FOR SELECT USING (true);
CREATE POLICY service_append ON project_assistant.code_graph_bindings FOR INSERT WITH CHECK (true);
CREATE POLICY service_update ON project_assistant.code_graph_bindings FOR UPDATE USING (true) WITH CHECK (true);
