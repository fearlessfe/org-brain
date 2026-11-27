import { Pool } from 'pg'
import { z } from 'zod'
import { extractMigrationRelations } from './migration-relations.js'
import { migrations, type Migration } from './migrations.js'

const RuntimeRoleSchema = z.object({
  rolsuper: z.literal(false),
  rolbypassrls: z.literal(false),
  rolcreaterole: z.literal(false),
  rolcreatedb: z.literal(false),
  owns_schema: z.literal(false),
  owns_database: z.literal(false),
  owns_relations: z.literal(false),
  schema_usage: z.literal(true),
  schema_create: z.literal(false),
  migrations_exists: z.literal(true),
  migrations_select: z.literal(true),
  migrations_mutable: z.literal(false)
})

const RelationPrivilegesSchema = z.object({
  invalid_tables: z.array(z.string()).length(0),
  invalid_views: z.array(z.string()).length(0),
  invalid_sequences: z.array(z.string()).length(0)
})

export async function verifyRuntimeDatabase(
  pool: Pool,
  expectedMigrations: readonly Migration[] = migrations
): Promise<void> {
  const result = await pool.query<Record<string, unknown>>(`
    SELECT r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb,
      pg_has_role(current_user, n.nspowner, 'MEMBER') AS owns_schema,
      pg_has_role(current_user, d.datdba, 'MEMBER') AS owns_database,
      has_schema_privilege(current_user, n.oid, 'USAGE') AS schema_usage,
      has_schema_privilege(current_user, n.oid, 'CREATE') AS schema_create,
      EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace = n.oid
        AND pg_has_role(current_user, c.relowner, 'MEMBER')) AS owns_relations,
      to_regclass('public.project_assistant_migrations') IS NOT NULL AS migrations_exists,
      CASE WHEN to_regclass('public.project_assistant_migrations') IS NULL THEN false
        ELSE has_table_privilege(current_user, 'public.project_assistant_migrations'::regclass, 'SELECT')
      END AS migrations_select,
      CASE WHEN to_regclass('public.project_assistant_migrations') IS NULL THEN false
        ELSE (
          has_table_privilege(current_user, 'public.project_assistant_migrations'::regclass, 'INSERT') OR
          has_table_privilege(current_user, 'public.project_assistant_migrations'::regclass, 'UPDATE') OR
          has_table_privilege(current_user, 'public.project_assistant_migrations'::regclass, 'DELETE') OR
          has_table_privilege(current_user, 'public.project_assistant_migrations'::regclass, 'TRUNCATE') OR
          has_table_privilege(current_user, 'public.project_assistant_migrations'::regclass, 'REFERENCES') OR
          has_table_privilege(current_user, 'public.project_assistant_migrations'::regclass, 'TRIGGER')
        )
      END AS migrations_mutable
    FROM pg_roles r, pg_namespace n, pg_database d
    WHERE r.rolname = current_user AND n.nspname = 'project_assistant'
      AND d.datname = current_database()`)
  if (!RuntimeRoleSchema.safeParse(result.rows[0]).success)
    throw new Error('Project assistant requires an independent runtime database role')

  const applied = z
    .array(z.object({ version: z.number().int(), name: z.string(), checksum: z.string() }))
    .parse(
      (
        await pool.query<Record<string, unknown>>(
          'SELECT version,name,checksum FROM public.project_assistant_migrations ORDER BY version'
        )
      ).rows
    )
  if (
    applied.length < expectedMigrations.length ||
    expectedMigrations.some((expected, index) => {
      const entry = applied[index]
      return (
        !entry ||
        entry.version !== expected.version ||
        entry.name !== expected.name ||
        entry.checksum !== expected.checksum
      )
    })
  )
    throw new Error('Runtime migration registry mismatch')

  const relations = extractMigrationRelations(expectedMigrations)
  const privilegeCheck = await pool.query<Record<string, unknown>>(
    `
      WITH ns AS (
        SELECT oid FROM pg_namespace WHERE nspname = 'project_assistant'
      ),
      invalid_tables AS (
        SELECT t.name
        FROM unnest($1::text[]) AS t(name)
        LEFT JOIN pg_class c
          ON c.relnamespace = (SELECT oid FROM ns)
          AND c.relname = t.name
          AND c.relkind IN ('r', 'p')
        WHERE c.oid IS NULL
          OR NOT has_table_privilege(current_user, c.oid, 'SELECT')
          OR NOT has_table_privilege(current_user, c.oid, 'INSERT')
          OR NOT has_table_privilege(current_user, c.oid, 'UPDATE')
          OR has_table_privilege(current_user, c.oid, 'DELETE')
          OR has_table_privilege(current_user, c.oid, 'TRUNCATE')
          OR has_table_privilege(current_user, c.oid, 'REFERENCES')
          OR has_table_privilege(current_user, c.oid, 'TRIGGER')
      ),
      invalid_views AS (
        SELECT v.name
        FROM unnest($2::text[]) AS v(name)
        LEFT JOIN pg_class c
          ON c.relnamespace = (SELECT oid FROM ns)
          AND c.relname = v.name
          AND c.relkind = 'v'
        WHERE c.oid IS NULL
          OR NOT has_table_privilege(current_user, c.oid, 'SELECT')
          OR has_table_privilege(current_user, c.oid, 'DELETE')
          OR has_table_privilege(current_user, c.oid, 'TRUNCATE')
          OR has_table_privilege(current_user, c.oid, 'REFERENCES')
          OR has_table_privilege(current_user, c.oid, 'TRIGGER')
      ),
      expected_sequences AS (
        SELECT s.name AS relname, seq.oid
        FROM unnest($3::text[]) AS s(name)
        LEFT JOIN pg_class seq
          ON seq.relnamespace = (SELECT oid FROM ns)
          AND seq.relname = s.name
          AND seq.relkind = 'S'
        UNION
        SELECT seq.relname, seq.oid
        FROM pg_class tbl
        JOIN unnest($1::text[]) AS t(name) ON t.name = tbl.relname
        JOIN pg_depend dep
          ON dep.refclassid = 'pg_class'::regclass
          AND dep.refobjid = tbl.oid
          AND dep.classid = 'pg_class'::regclass
          AND dep.deptype IN ('a', 'i')
        JOIN pg_class seq
          ON seq.oid = dep.objid
          AND seq.relnamespace = (SELECT oid FROM ns)
          AND seq.relkind = 'S'
        WHERE tbl.relnamespace = (SELECT oid FROM ns)
          AND tbl.relkind IN ('r', 'p')
      ),
      invalid_sequences AS (
        SELECT relname
        FROM expected_sequences
        WHERE oid IS NULL
          OR NOT has_sequence_privilege(current_user, oid, 'USAGE')
          OR has_sequence_privilege(current_user, oid, 'UPDATE')
      )
      SELECT
        ARRAY(SELECT name FROM invalid_tables ORDER BY name) AS invalid_tables,
        ARRAY(SELECT name FROM invalid_views ORDER BY name) AS invalid_views,
        ARRAY(SELECT relname FROM invalid_sequences ORDER BY relname) AS invalid_sequences
    `,
    [relations.tables, relations.views, relations.sequences]
  )
  if (!RelationPrivilegesSchema.safeParse(privilegeCheck.rows[0]).success)
    throw new Error('Runtime relation privileges mismatch')
}

export async function openRuntimeDatabase(databaseUrl: string): Promise<Pool> {
  const pool = new Pool({ connectionString: databaseUrl, max: 10, connectionTimeoutMillis: 5000 })
  pool.on('error', () =>
    process.stderr.write('{"event":"project_assistant_database_idle_error"}\n')
  )
  try {
    await verifyRuntimeDatabase(pool)
    return pool
  } catch {
    await pool.end()
    throw new Error(
      'Project assistant runtime database unavailable, incorrectly provisioned or migrations not current'
    )
  }
}
