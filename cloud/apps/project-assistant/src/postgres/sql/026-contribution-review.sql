-- Keep immutable message authorship when a former participant loses room access.
CREATE TABLE project_assistant.private_room_access (
  participant_id uuid PRIMARY KEY REFERENCES project_assistant.conversation_participants(id),
  granted boolean NOT NULL
);
ALTER TABLE project_assistant.private_room_access ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_read ON project_assistant.private_room_access FOR SELECT USING(true);
CREATE POLICY service_insert ON project_assistant.private_room_access FOR INSERT WITH CHECK(true);
CREATE POLICY service_update ON project_assistant.private_room_access FOR UPDATE USING(true) WITH CHECK(true);
CREATE VIEW project_assistant.visible_room_members AS
  SELECT cp.* FROM project_assistant.conversation_participants cp
  JOIN project_assistant.project_members pm USING(project_id,subject)
  WHERE cp.kind='user' AND pm.status='active' AND NOT EXISTS (
    SELECT 1 FROM project_assistant.private_room_access a WHERE a.participant_id=cp.id AND NOT a.granted
  );

CREATE FUNCTION project_assistant.revoke_private_rooms(project uuid, member uuid)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO project_assistant.private_room_access(participant_id,granted)
  SELECT cp.id,false FROM project_assistant.conversation_participants cp
  JOIN project_assistant.conversations c ON c.id=cp.conversation_id
  WHERE cp.project_id=project AND cp.subject=member AND NOT c.is_general AND NOT c.is_workspace_agent
  ON CONFLICT(participant_id) DO UPDATE SET granted=false;
$$;
SELECT project_assistant.revoke_private_rooms(project_id,subject)
  FROM project_assistant.project_members WHERE status='revoked';
CREATE FUNCTION project_assistant.on_project_member_revoked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM project_assistant.revoke_private_rooms(NEW.project_id,NEW.subject);
  RETURN NEW;
END;
$$;
CREATE TRIGGER revoke_private_rooms AFTER UPDATE OF status ON project_assistant.project_members
  FOR EACH ROW WHEN (NEW.status='revoked' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION project_assistant.on_project_member_revoked();

CREATE TABLE project_assistant.plan_roles (
  plan_id uuid PRIMARY KEY,
  project_id uuid NOT NULL,
  executor uuid NOT NULL,
  reviewer uuid NOT NULL,
  FOREIGN KEY (plan_id,project_id) REFERENCES project_assistant.plans(id,project_id),
  FOREIGN KEY (project_id,executor) REFERENCES project_assistant.project_members(project_id,subject),
  FOREIGN KEY (project_id,reviewer) REFERENCES project_assistant.project_members(project_id,subject)
);
CREATE TABLE project_assistant.contribution_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  position bigserial UNIQUE NOT NULL,
  project_id uuid NOT NULL,
  plan_id uuid NOT NULL,
  version bigint NOT NULL,
  subject uuid NOT NULL,
  evaluator uuid NOT NULL,
  message_id uuid REFERENCES project_assistant.messages(id),
  work_revision integer,
  dimension text NOT NULL CHECK (dimension IN ('risk','decision','delivery','inspection')),
  CHECK (num_nonnulls(message_id,work_revision)=1),
  FOREIGN KEY (plan_id,version) REFERENCES project_assistant.plan_versions(plan_id,version),
  FOREIGN KEY (plan_id,project_id) REFERENCES project_assistant.plans(id,project_id),
  FOREIGN KEY (plan_id,work_revision) REFERENCES project_assistant.plan_work_events(plan_id,revision),
  FOREIGN KEY (project_id,subject) REFERENCES project_assistant.project_members(project_id,subject),
  FOREIGN KEY (project_id,evaluator) REFERENCES project_assistant.project_members(project_id,subject)
);
CREATE UNIQUE INDEX contribution_message_once ON project_assistant.contribution_reviews
  (plan_id,message_id,dimension,(subject=evaluator)) WHERE message_id IS NOT NULL;
CREATE UNIQUE INDEX contribution_work_once ON project_assistant.contribution_reviews
  (plan_id,work_revision,dimension,(subject=evaluator)) WHERE work_revision IS NOT NULL;
CREATE INDEX contribution_project_summary ON project_assistant.contribution_reviews(project_id,subject,dimension);
CREATE TABLE project_assistant.contribution_revisions (
  review_id uuid NOT NULL REFERENCES project_assistant.contribution_reviews(id),
  revision integer NOT NULL CHECK (revision>0),
  actor uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('rate','dispute','resolve')),
  status text NOT NULL CHECK (status IN ('published','disputed','withdrawn')),
  grade text CHECK (grade IN ('needs-improvement','meets','exceeds','insufficient')),
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 4000),
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(review_id,revision),
  CHECK ((status='withdrawn')=(grade IS NULL))
);
ALTER TABLE project_assistant.plan_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_assistant.contribution_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_assistant.contribution_revisions ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_read ON project_assistant.plan_roles FOR SELECT USING(true);
CREATE POLICY service_insert ON project_assistant.plan_roles FOR INSERT WITH CHECK(true);
CREATE POLICY service_update ON project_assistant.plan_roles FOR UPDATE USING(true) WITH CHECK(true);
CREATE POLICY service_read ON project_assistant.contribution_reviews FOR SELECT USING(true);
CREATE POLICY service_insert ON project_assistant.contribution_reviews FOR INSERT WITH CHECK(true);
CREATE POLICY service_read ON project_assistant.contribution_revisions FOR SELECT USING(true);
CREATE POLICY service_insert ON project_assistant.contribution_revisions FOR INSERT WITH CHECK(true);

-- Keep assessments written by older clients in the same revision history.
CREATE FUNCTION project_assistant.import_work_self_review(e project_assistant.plan_work_events)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE review uuid;
BEGIN
  INSERT INTO project_assistant.contribution_reviews(project_id,plan_id,version,subject,evaluator,message_id,dimension)
  SELECT p.project_id,e.plan_id,e.version,e.actor,e.actor,e.source_id,e.action->>'dimension'
  FROM project_assistant.plans p
  JOIN project_assistant.messages m ON m.id=e.source_id
  JOIN project_assistant.conversation_participants author ON author.id=m.participant_id
    AND author.project_id=p.project_id AND author.subject=e.actor
  WHERE p.id=e.plan_id ON CONFLICT DO NOTHING RETURNING id INTO review;
  IF review IS NOT NULL THEN
    INSERT INTO project_assistant.contribution_revisions(review_id,revision,actor,action,status,grade,reason,at)
    VALUES(review,1,e.actor,'rate','published',e.action->>'grade',e.action->>'reason',e.recorded_at);
  END IF;
END;
$$;
SELECT project_assistant.import_work_self_review(e) FROM project_assistant.plan_work_events e WHERE e.action->>'kind'='self-review';
CREATE FUNCTION project_assistant.on_work_self_review() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM project_assistant.import_work_self_review(NEW);
  RETURN NEW;
END;
$$;
CREATE TRIGGER import_work_self_review AFTER INSERT ON project_assistant.plan_work_events
  FOR EACH ROW WHEN (NEW.action->>'kind'='self-review') EXECUTE FUNCTION project_assistant.on_work_self_review();
