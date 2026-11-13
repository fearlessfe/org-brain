import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { ProjectIdSchema, SubjectSchema } from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'

export async function withRejectedClientWrite(
  input: {
    databaseUrl: string
    projectId: string
    subject: string
    projectName: string
    target: 'context' | 'plan'
  },
  verify: () => Promise<void>
) {
  const url = new URL(input.databaseUrl)
  const target = {
    context: { table: 'context_sync_outbox', prefix: 'Desktop context plan ' },
    plan: { table: 'plan_versions', prefix: 'Desktop plan failure ' }
  }[input.target]
  if (
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    !input.projectName.startsWith(target.prefix)
  ) {
    throw new Error('Write fault fixture requires a loopback test project')
  }
  const projectId = ProjectIdSchema.parse(input.projectId)
  const subject = SubjectSchema.parse(input.subject)
  const pool = new Pool({
    connectionString: input.databaseUrl,
    max: 1,
    connectionTimeoutMillis: 5000
  })
  const name = `client_save_${randomUUID().replaceAll('-', '')}`
  try {
    const project = await pool.query(
      'SELECT id FROM project_assistant.projects WHERE id=$1 AND owner_subject=$2 AND name=$3',
      [projectId, subject, input.projectName]
    )
    if (project.rowCount !== 1) {
      throw new Error('Write fault fixture project did not match')
    }
    await pool.query('BEGIN')
    try {
      await pool.query(`CREATE SEQUENCE project_assistant.${name};
        GRANT USAGE ON SEQUENCE project_assistant.${name} TO PUBLIC;
        CREATE FUNCTION project_assistant.${name}() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN
          IF NEW.project_id = '${projectId}'::uuid THEN
            PERFORM pg_catalog.nextval('project_assistant.${name}'::regclass);
            RAISE EXCEPTION 'Client write rejected';
          END IF;
          RETURN NEW;
        END; $$;
        CREATE TRIGGER ${name} BEFORE INSERT ON project_assistant.${target.table}
        FOR EACH ROW EXECUTE FUNCTION project_assistant.${name}();`)
      await pool.query('COMMIT')
    } catch (error) {
      await pool.query('ROLLBACK')
      throw error
    }
    try {
      await verify()
      // Sequence advances survive rollback, proving the tested save reached this fault.
      const counter = z
        .object({ last_value: z.coerce.number().int().positive(), is_called: z.literal(true) })
        .parse(
          (await pool.query(`SELECT last_value,is_called FROM project_assistant.${name}`)).rows[0]
        )
      return { rejectedWrites: counter.last_value }
    } finally {
      await pool.query(`DROP TRIGGER ${name} ON project_assistant.${target.table};
        DROP FUNCTION project_assistant.${name}();
        DROP SEQUENCE project_assistant.${name};`)
    }
  } finally {
    await pool.end()
  }
}
