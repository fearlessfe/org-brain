ALTER TABLE project_assistant.turns ADD COLUMN secret_interactions boolean NOT NULL DEFAULT false;

CREATE TABLE project_assistant.cloud_credentials (
  issuer text NOT NULL,
  subject uuid NOT NULL,
  name text NOT NULL,
  envelope jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (issuer, subject, name)
);

CREATE TABLE project_assistant.cloud_secret_requests (
  id uuid PRIMARY KEY,
  issuer text NOT NULL,
  subject uuid NOT NULL,
  turn_id uuid NOT NULL REFERENCES project_assistant.turns(id),
  attempt_id uuid NOT NULL,
  generation bigint NOT NULL,
  worker_id text NOT NULL,
  request jsonb NOT NULL,
  state text NOT NULL CHECK (state IN ('pending','approved','executing','resolved')),
  receipt jsonb,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (attempt_id, turn_id) REFERENCES project_assistant.generation_attempts(id, turn_id)
);
CREATE UNIQUE INDEX cloud_secret_request_subject_pending
  ON project_assistant.cloud_secret_requests(issuer, subject) WHERE state <> 'resolved';
CREATE INDEX cloud_secret_request_turn ON project_assistant.cloud_secret_requests(turn_id, attempt_id);
