CREATE TABLE project_assistant.final_model_requests (
  id uuid PRIMARY KEY,
  attempt_id uuid NOT NULL REFERENCES project_assistant.generation_attempts(id),
  snapshot_id uuid NOT NULL REFERENCES project_assistant.context_snapshots(id),
  claim_generation bigint NOT NULL CHECK (claim_generation > 0),
  request_body text NOT NULL CHECK (octet_length(request_body) <= 4000000),
  input_tokens bigint NOT NULL CHECK (input_tokens BETWEEN 0 AND 9007199254740991),
  output_tokens bigint NOT NULL CHECK (output_tokens BETWEEN 1 AND 9007199254740991),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (jsonb_typeof(request_body::jsonb) = 'object')
);
CREATE INDEX final_model_requests_attempt ON project_assistant.final_model_requests(attempt_id, created_at);
CREATE TRIGGER final_model_request_immutable BEFORE UPDATE OR DELETE ON project_assistant.final_model_requests
  FOR EACH ROW EXECUTE FUNCTION project_assistant.protect_context_history();
REVOKE ALL ON project_assistant.final_model_requests FROM PUBLIC;
ALTER TABLE project_assistant.final_model_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible_final_model_request ON project_assistant.final_model_requests FOR SELECT USING (
  EXISTS(SELECT 1 FROM project_assistant.context_snapshots s WHERE s.id=snapshot_id)
);
CREATE POLICY append_final_model_request ON project_assistant.final_model_requests FOR INSERT WITH CHECK(true);
