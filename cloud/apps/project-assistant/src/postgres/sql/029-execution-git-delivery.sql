ALTER TABLE project_assistant.execution_runs ADD COLUMN git_delivery jsonb;
CREATE UNIQUE INDEX execution_run_submission ON project_assistant.execution_runs(plan_id, submission_revision) WHERE submission_revision IS NOT NULL;
