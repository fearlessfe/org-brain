ALTER TABLE project_assistant.cloud_credentials ADD COLUMN identity jsonb;
CREATE INDEX cloud_credentials_service
  ON project_assistant.cloud_credentials(issuer,subject,(identity->>'service'));
CREATE UNIQUE INDEX cloud_credentials_identity
  ON project_assistant.cloud_credentials(issuer,subject,(identity->>'service'),(coalesce(identity->>'account','')),(identity->>'kind'))
  WHERE identity IS NOT NULL;
