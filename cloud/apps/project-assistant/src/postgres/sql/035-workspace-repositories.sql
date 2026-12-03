ALTER TABLE project_assistant.projects ADD COLUMN repositories text[] NOT NULL DEFAULT '{}';

UPDATE project_assistant.projects
SET repositories = ARRAY[checkout->>'repositoryUrl']
WHERE checkout->>'repositoryUrl' IS NOT NULL;
