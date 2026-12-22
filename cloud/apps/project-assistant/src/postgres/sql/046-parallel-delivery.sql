ALTER TABLE project_assistant.execution_hosts
  ADD COLUMN supports_parallel boolean NOT NULL DEFAULT false;

ALTER TABLE project_assistant.execution_runs
  ADD COLUMN parallel_job jsonb CHECK (parallel_job IS NULL OR
    (jsonb_typeof(parallel_job) = 'object' AND verifier IS NOT NULL AND rework_start IS NULL));
