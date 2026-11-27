-- Idempotently synchronize least-privilege runtime grants after applying migrations.
-- Requires session or transaction setting `project_assistant.runtime_role`.
DO $$
DECLARE
  target_role text := nullif(btrim(current_setting('project_assistant.runtime_role', true)), '');
  role_row record;
BEGIN
  IF target_role IS NULL THEN
    RAISE EXCEPTION 'project_assistant.runtime_role setting is required';
  END IF;

  SELECT r.oid, r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb,
    pg_has_role(r.oid, d.datdba, 'MEMBER') AS owns_database,
    EXISTS (
      SELECT 1 FROM pg_namespace n
      WHERE n.nspname = 'project_assistant' AND pg_has_role(r.oid, n.nspowner, 'MEMBER')
    ) AS owns_schema,
    EXISTS (
      SELECT 1 FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'project_assistant' AND pg_has_role(r.oid, c.relowner, 'MEMBER')
    ) AS owns_relations
  INTO role_row
  FROM pg_roles r, pg_database d
  WHERE r.rolname = target_role AND d.datname = current_database();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Runtime role % does not exist', target_role;
  END IF;

  IF role_row.rolsuper OR role_row.rolbypassrls OR role_row.rolcreaterole OR role_row.rolcreatedb
    OR role_row.owns_database OR role_row.owns_schema OR role_row.owns_relations THEN
    RAISE EXCEPTION 'Runtime role % violates least-privilege boundaries', target_role;
  END IF;

  IF to_regnamespace('project_assistant') IS NULL
    OR to_regclass('public.project_assistant_migrations') IS NULL THEN
    RAISE EXCEPTION 'Project assistant migrations must be applied before granting runtime privileges';
  END IF;

  EXECUTE format('REVOKE ALL ON SCHEMA project_assistant FROM %I', target_role);
  EXECUTE format('GRANT USAGE ON SCHEMA project_assistant TO %I', target_role);

  EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA project_assistant FROM %I', target_role);
  EXECUTE format(
    'GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA project_assistant TO %I',
    target_role
  );

  EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA project_assistant FROM %I', target_role);
  EXECUTE format('GRANT USAGE ON ALL SEQUENCES IN SCHEMA project_assistant TO %I', target_role);

  EXECUTE format('REVOKE ALL ON TABLE public.project_assistant_migrations FROM %I', target_role);
  EXECUTE format('GRANT SELECT ON TABLE public.project_assistant_migrations TO %I', target_role);
END;
$$;
