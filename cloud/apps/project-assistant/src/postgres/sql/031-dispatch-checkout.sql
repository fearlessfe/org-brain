ALTER TABLE project_assistant.projects ADD COLUMN checkout jsonb;
ALTER TABLE project_assistant.plans ADD COLUMN checkout jsonb;
ALTER TABLE project_assistant.execution_runs ADD COLUMN checkout jsonb, ADD COLUMN rework_start jsonb;
