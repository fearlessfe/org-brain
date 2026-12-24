ALTER TABLE project_assistant.local_agent_dispatches
  DROP CONSTRAINT local_agent_dispatches_repository_ids_check,
  DROP CONSTRAINT local_agent_dispatches_git_delivery_check,
  ADD CONSTRAINT local_agent_dispatches_workspace_check CHECK (
    (git_delivery = 'local-worktree-only' AND cardinality(repository_ids) = 1)
    OR (
      git_delivery = 'temporary-directory'
      AND cardinality(repository_ids) = 0
      AND repository_keys = '[]'::jsonb
      AND action = 'modify'
      AND NOT compound_modify_after_inspect
      AND NOT uses_shared_room_context
      AND preferred_agent IN ('codex', 'kimi', 'claude')
    )
  );
