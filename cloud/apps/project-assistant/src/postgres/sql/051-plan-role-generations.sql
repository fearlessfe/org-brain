ALTER TABLE project_assistant.plan_roles
  ADD COLUMN executor_generation bigint NOT NULL DEFAULT 0,
  ADD COLUMN reviewer_generation bigint NOT NULL DEFAULT 0;

CREATE FUNCTION project_assistant.advance_plan_role_generations() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.executor_generation := OLD.executor_generation + (NEW.executor IS DISTINCT FROM OLD.executor)::int;
  NEW.reviewer_generation := OLD.reviewer_generation + (NEW.reviewer IS DISTINCT FROM OLD.reviewer)::int;
  RETURN NEW;
END;
$$;

CREATE TRIGGER plan_role_generations BEFORE UPDATE ON project_assistant.plan_roles
  FOR EACH ROW EXECUTE FUNCTION project_assistant.advance_plan_role_generations();
