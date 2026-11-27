CREATE TABLE project_assistant.contribution_draft_jobs (
  plan_id uuid NOT NULL,
  revision integer NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  done boolean NOT NULL DEFAULT false,
  PRIMARY KEY (plan_id, revision),
  FOREIGN KEY (plan_id, revision) REFERENCES project_assistant.plan_work_events(plan_id, revision)
);
CREATE INDEX contribution_draft_pending ON project_assistant.contribution_draft_jobs(available_at) WHERE NOT done;

CREATE TABLE project_assistant.contribution_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id uuid NOT NULL,
  milestone integer NOT NULL,
  message_id uuid REFERENCES project_assistant.messages(id),
  work_revision integer,
  subject uuid NOT NULL,
  dimension text NOT NULL,
  quote text NOT NULL,
  grade text NOT NULL,
  confirmed boolean NOT NULL DEFAULT false,
  CHECK (num_nonnulls(message_id,work_revision)=1),
  FOREIGN KEY (plan_id, milestone) REFERENCES project_assistant.contribution_draft_jobs(plan_id, revision),
  FOREIGN KEY (plan_id, work_revision) REFERENCES project_assistant.plan_work_events(plan_id, revision)
);
CREATE UNIQUE INDEX contribution_draft_message ON project_assistant.contribution_drafts(plan_id,milestone,message_id,dimension) WHERE message_id IS NOT NULL;
CREATE UNIQUE INDEX contribution_draft_work ON project_assistant.contribution_drafts(plan_id,milestone,work_revision,dimension) WHERE work_revision IS NOT NULL;
ALTER TABLE project_assistant.contribution_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_assistant.contribution_draft_jobs ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_read ON project_assistant.contribution_drafts FOR SELECT USING(true);
CREATE POLICY service_insert ON project_assistant.contribution_drafts FOR INSERT WITH CHECK(true);
CREATE POLICY service_update ON project_assistant.contribution_drafts FOR UPDATE USING(true) WITH CHECK(true);
CREATE POLICY service_read ON project_assistant.contribution_draft_jobs FOR SELECT USING(true);
CREATE POLICY service_insert ON project_assistant.contribution_draft_jobs FOR INSERT WITH CHECK(true);
CREATE POLICY service_update ON project_assistant.contribution_draft_jobs FOR UPDATE USING(true) WITH CHECK(true);
