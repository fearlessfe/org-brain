CREATE TABLE project_assistant.project_deliverables (
  id uuid PRIMARY KEY,
  project_id uuid NOT NULL REFERENCES project_assistant.projects(id) ON DELETE CASCADE,
  plan_id uuid REFERENCES project_assistant.plans(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  current_revision_id uuid
);
CREATE INDEX project_deliverables_project_idx
  ON project_assistant.project_deliverables(project_id, created_at DESC);
CREATE INDEX project_deliverables_plan_idx
  ON project_assistant.project_deliverables(plan_id, created_at DESC) WHERE plan_id IS NOT NULL;

CREATE TABLE project_assistant.project_deliverable_revisions (
  id uuid PRIMARY KEY,
  deliverable_id uuid NOT NULL REFERENCES project_assistant.project_deliverables(id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK (revision > 0 AND revision <= 100),
  status text NOT NULL CHECK (status IN ('uploading', 'ready', 'failed')),
  object_key text NOT NULL UNIQUE CHECK (char_length(object_key) BETWEEN 1 AND 1024),
  file_name text NOT NULL CHECK (char_length(btrim(file_name)) BETWEEN 1 AND 255),
  media_type text NOT NULL CHECK (char_length(media_type) BETWEEN 3 AND 255),
  byte_size bigint NOT NULL CHECK (byte_size > 0 AND byte_size <= 5000000000),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  text_content text CHECK (text_content IS NULL OR octet_length(text_content) <= 2097152),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  UNIQUE (deliverable_id, revision),
  CHECK ((status = 'ready') = (completed_at IS NOT NULL))
);
CREATE INDEX project_deliverable_revisions_deliverable_idx
  ON project_assistant.project_deliverable_revisions(deliverable_id, revision DESC);

CREATE TABLE project_assistant.plan_work_submission_deliverables (
  plan_id uuid NOT NULL,
  submission_revision integer NOT NULL,
  deliverable_id uuid NOT NULL REFERENCES project_assistant.project_deliverables(id),
  revision_id uuid NOT NULL REFERENCES project_assistant.project_deliverable_revisions(id),
  position integer NOT NULL CHECK (position >= 0 AND position < 20),
  role text NOT NULL CHECK (role IN ('primary', 'supporting')),
  PRIMARY KEY (plan_id, submission_revision, deliverable_id),
  UNIQUE (plan_id, submission_revision, position),
  FOREIGN KEY (plan_id, submission_revision)
    REFERENCES project_assistant.plan_work_events(plan_id, revision)
);

CREATE FUNCTION project_assistant.protect_project_deliverable_revision() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status = 'ready' THEN
    RAISE EXCEPTION 'project deliverable revisions are immutable once ready';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.deliverable_id IS DISTINCT FROM OLD.deliverable_id
    OR NEW.revision IS DISTINCT FROM OLD.revision
    OR NEW.object_key IS DISTINCT FROM OLD.object_key
    OR NEW.file_name IS DISTINCT FROM OLD.file_name
    OR NEW.media_type IS DISTINCT FROM OLD.media_type
    OR NEW.byte_size IS DISTINCT FROM OLD.byte_size
    OR NEW.sha256 IS DISTINCT FROM OLD.sha256
    OR NEW.created_by IS DISTINCT FROM OLD.created_by
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'project deliverable revision identity is immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER project_deliverable_revision_immutable
  BEFORE UPDATE OR DELETE ON project_assistant.project_deliverable_revisions
  FOR EACH ROW EXECUTE FUNCTION project_assistant.protect_project_deliverable_revision();
CREATE TRIGGER plan_work_submission_deliverables_immutable
  BEFORE UPDATE OR DELETE ON project_assistant.plan_work_submission_deliverables
  FOR EACH ROW EXECUTE FUNCTION project_assistant.protect_context_history();

ALTER TABLE project_assistant.project_deliverables ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_assistant.project_deliverable_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_assistant.plan_work_submission_deliverables ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_read ON project_assistant.project_deliverables FOR SELECT USING (true);
CREATE POLICY service_insert ON project_assistant.project_deliverables FOR INSERT WITH CHECK (true);
CREATE POLICY service_update ON project_assistant.project_deliverables FOR UPDATE USING (true) WITH CHECK (true);
CREATE POLICY service_read ON project_assistant.project_deliverable_revisions FOR SELECT USING (true);
CREATE POLICY service_insert ON project_assistant.project_deliverable_revisions FOR INSERT WITH CHECK (true);
CREATE POLICY service_update ON project_assistant.project_deliverable_revisions FOR UPDATE USING (true) WITH CHECK (true);
CREATE POLICY service_read ON project_assistant.plan_work_submission_deliverables FOR SELECT USING (true);
CREATE POLICY service_insert ON project_assistant.plan_work_submission_deliverables FOR INSERT WITH CHECK (true);
