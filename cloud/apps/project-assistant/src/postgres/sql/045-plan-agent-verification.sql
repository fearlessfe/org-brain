ALTER TABLE project_assistant.execution_hosts
  ADD COLUMN supports_verification boolean NOT NULL DEFAULT false;

ALTER TABLE project_assistant.execution_runs
  ADD COLUMN verifier text CHECK (verifier IN ('codex', 'claude') AND verifier <> agent AND agent <> 'pi');
