CREATE TABLE project_assistant.personal_connectors (
  issuer text NOT NULL,
  subject uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('qq','163','126','google')),
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  account text,
  envelope jsonb,
  sources text[] NOT NULL DEFAULT '{}',
  oauth_state uuid UNIQUE,
  pending jsonb,
  expires_at timestamptz,
  PRIMARY KEY (issuer, subject, provider),
  CHECK ((account IS NULL) = (envelope IS NULL))
);
ALTER TABLE project_assistant.personal_connectors ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_read ON project_assistant.personal_connectors FOR SELECT USING (true);
CREATE POLICY service_insert ON project_assistant.personal_connectors FOR INSERT WITH CHECK (true);
CREATE POLICY service_update ON project_assistant.personal_connectors FOR UPDATE USING (true);
