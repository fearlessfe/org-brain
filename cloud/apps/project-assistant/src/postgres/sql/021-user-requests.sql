ALTER TABLE project_assistant.cloud_secret_requests RENAME TO user_requests;
ALTER TABLE project_assistant.turns ADD COLUMN user_interactions boolean NOT NULL DEFAULT false;
