CREATE TABLE project_assistant.office_connectors (
  issuer text NOT NULL,
  scope text NOT NULL CHECK (scope IN ('personal', 'workspace')),
  owner_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('dingtalk', 'wecom', 'feishu')),
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  label text,
  envelope jsonb,
  oauth_state uuid UNIQUE,
  pending jsonb,
  expires_at timestamptz,
  PRIMARY KEY (issuer, scope, owner_id, provider),
  CHECK ((label IS NULL) = (envelope IS NULL)),
  CHECK (oauth_state IS NULL OR (scope = 'personal' AND provider <> 'wecom' AND envelope IS NULL))
);
ALTER TABLE project_assistant.office_connectors ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_read ON project_assistant.office_connectors FOR SELECT USING (true);
CREATE POLICY service_insert ON project_assistant.office_connectors FOR INSERT WITH CHECK (true);
CREATE POLICY service_update ON project_assistant.office_connectors FOR UPDATE USING (true) WITH CHECK (true);
