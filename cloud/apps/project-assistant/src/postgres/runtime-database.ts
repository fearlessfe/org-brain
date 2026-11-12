import { Pool } from 'pg'
import { z } from 'zod'

const RuntimeRoleSchema = z.object({
  rolsuper: z.literal(false),
  rolbypassrls: z.literal(false),
  rolcreaterole: z.literal(false),
  rolcreatedb: z.literal(false),
  owns_schema: z.literal(false),
  owns_database: z.literal(false),
  owns_relations: z.literal(false),
  schema_usage: z.literal(true)
})

export async function openRuntimeDatabase(databaseUrl: string): Promise<Pool> {
  const pool = new Pool({ connectionString: databaseUrl, max: 10, connectionTimeoutMillis: 5000 })
  pool.on('error', () =>
    process.stderr.write('{"event":"project_assistant_database_idle_error"}\n')
  )
  try {
    const result = await pool.query<Record<string, unknown>>(`
      SELECT r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb,
        pg_has_role(current_user, n.nspowner, 'MEMBER') AS owns_schema,
        pg_has_role(current_user, d.datdba, 'MEMBER') AS owns_database,
        has_schema_privilege(current_user, n.oid, 'USAGE') AS schema_usage,
        EXISTS (SELECT 1 FROM pg_class c WHERE c.relnamespace = n.oid
          AND pg_has_role(current_user, c.relowner, 'MEMBER')) AS owns_relations
      FROM pg_roles r, pg_namespace n, pg_database d
      WHERE r.rolname = current_user AND n.nspname = 'project_assistant'
        AND d.datname = current_database()`)
    if (!RuntimeRoleSchema.safeParse(result.rows[0]).success)
      throw new Error('Project assistant requires an independent runtime database role')
    return pool
  } catch {
    await pool.end()
    throw new Error('Project assistant runtime database unavailable or incorrectly provisioned')
  }
}
