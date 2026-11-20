CREATE TABLE project_assistant.plan_work (
  plan_id uuid PRIMARY KEY REFERENCES project_assistant.plans(id),
  version bigint NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  stage text NOT NULL CHECK (stage IN ('discussion','approved','deferred','changes-requested','ready','in-progress','submitted','rework','accepted')),
  task_id uuid UNIQUE,
  criteria text[] NOT NULL,
  submission integer,
  FOREIGN KEY (plan_id,version) REFERENCES project_assistant.plan_versions(plan_id,version)
);

CREATE TABLE project_assistant.plan_work_events (
  plan_id uuid NOT NULL REFERENCES project_assistant.plan_work(plan_id),
  version bigint NOT NULL,
  revision integer NOT NULL,
  actor uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  action jsonb NOT NULL,
  source_id uuid,
  execution_context_version bigint,
  CHECK ((action->>'kind' = 'start') = (execution_context_version IS NOT NULL)),
  PRIMARY KEY (plan_id,revision),
  FOREIGN KEY (plan_id,version) REFERENCES project_assistant.plan_versions(plan_id,version),
  CHECK ((action->>'kind' = 'self-review') = (source_id IS NOT NULL))
);
CREATE UNIQUE INDEX plan_work_self_review ON project_assistant.plan_work_events
  (plan_id,actor,source_id,(action->>'dimension')) WHERE source_id IS NOT NULL;
ALTER TABLE project_assistant.plan_work ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_assistant.plan_work_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_read ON project_assistant.plan_work FOR SELECT USING (true);
CREATE POLICY service_insert ON project_assistant.plan_work FOR INSERT WITH CHECK (true);
CREATE POLICY service_update ON project_assistant.plan_work FOR UPDATE USING (true) WITH CHECK (true);
CREATE POLICY service_read ON project_assistant.plan_work_events FOR SELECT USING (true);
CREATE POLICY service_insert ON project_assistant.plan_work_events FOR INSERT WITH CHECK (true);
