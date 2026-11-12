ALTER TABLE project_assistant.generation_effects
  DROP CONSTRAINT generation_effects_kind_check;
ALTER TABLE project_assistant.generation_effects
  ADD CONSTRAINT generation_effects_kind_check CHECK (kind IN ('context', 'proposal', 'extraction'));
