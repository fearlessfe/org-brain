-- Apply separately as a role allowed to manage realtime.messages policies, after migration 004.
BEGIN;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = 'realtime.messages'::regclass AND relrowsecurity) THEN
    RAISE EXCEPTION 'Realtime messages must have row security enabled';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION project_assistant.can_receive_project_changes(topic text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM project_assistant.project_members pm
    WHERE topic = 'project-assistant:project:' || pm.project_id::text
      AND pm.subject = auth.uid() AND pm.status = 'active'
  );
$$;
REVOKE ALL ON FUNCTION project_assistant.can_receive_project_changes(text) FROM PUBLIC;
GRANT USAGE ON SCHEMA project_assistant TO authenticated;
GRANT EXECUTE ON FUNCTION project_assistant.can_receive_project_changes(text) TO authenticated;

DROP POLICY IF EXISTS project_assistant_receive ON realtime.messages;
CREATE POLICY project_assistant_receive ON realtime.messages FOR SELECT TO authenticated
  USING (topic = (SELECT realtime.topic()) AND extension = 'broadcast'
    AND project_assistant.can_receive_project_changes((SELECT realtime.topic())));

DROP POLICY IF EXISTS project_assistant_receive_scope ON realtime.messages;
CREATE POLICY project_assistant_receive_scope ON realtime.messages AS RESTRICTIVE FOR SELECT TO authenticated
  USING (
    topic NOT LIKE 'project-assistant:%'
    OR (topic = (SELECT realtime.topic()) AND extension = 'broadcast'
      AND project_assistant.can_receive_project_changes((SELECT realtime.topic())))
  );

DROP POLICY IF EXISTS project_assistant_no_client_publish ON realtime.messages;
CREATE POLICY project_assistant_no_client_publish ON realtime.messages AS RESTRICTIVE FOR INSERT TO authenticated, anon
  WITH CHECK (topic NOT LIKE 'project-assistant:%');
DROP POLICY IF EXISTS project_assistant_no_anonymous_receive ON realtime.messages;
CREATE POLICY project_assistant_no_anonymous_receive ON realtime.messages AS RESTRICTIVE FOR SELECT TO anon
  USING (topic NOT LIKE 'project-assistant:%');
COMMIT;
