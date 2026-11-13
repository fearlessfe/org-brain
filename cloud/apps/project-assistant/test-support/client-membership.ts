import { Pool } from 'pg'
import { ProjectIdSchema, SubjectSchema } from '@orca-cloud/project-assistant-contract'

export async function withRevokedClientProject(
  input: { databaseUrl: string; projectId: string; subject: string; projectName: string },
  verify: () => Promise<void>
) {
  const url = new URL(input.databaseUrl)
  if (
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    !input.projectName.startsWith('Desktop access ')
  ) {
    throw new Error('Client membership fixture requires a loopback test project')
  }
  const projectId = ProjectIdSchema.parse(input.projectId)
  const subject = SubjectSchema.parse(input.subject)
  const pool = new Pool({
    connectionString: input.databaseUrl,
    max: 1,
    connectionTimeoutMillis: 5000
  })
  async function change(from: 'active' | 'revoked', to: 'active' | 'revoked') {
    const result = await pool.query(
      `UPDATE project_assistant.project_members m SET status=$4
       FROM project_assistant.projects p WHERE m.project_id=p.id AND p.id=$1
       AND p.owner_subject=$2 AND m.subject=$2 AND p.name=$3 AND m.status=$5`,
      [projectId, subject, input.projectName, to, from]
    )
    if (result.rowCount !== 1) throw new Error('Test project membership did not match')
  }
  try {
    await change('active', 'revoked')
    try {
      await verify()
    } finally {
      await change('revoked', 'active')
    }
  } finally {
    await pool.end()
  }
}
