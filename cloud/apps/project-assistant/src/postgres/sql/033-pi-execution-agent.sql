ALTER TABLE project_assistant.execution_runs
  DROP CONSTRAINT execution_runs_agent_check,
  ADD CONSTRAINT execution_runs_agent_check CHECK (agent IN ('codex','claude','kimi','pi'));
