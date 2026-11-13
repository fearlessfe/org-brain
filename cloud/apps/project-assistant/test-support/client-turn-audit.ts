import { Pool } from 'pg'
import { z } from 'zod'
import {
  AttemptSchema,
  ProjectIdSchema,
  SubjectSchema,
  TurnIdSchema,
  TurnEventSchema
} from '@orca-cloud/project-assistant-contract'

export async function readClientTurnAudit(input: {
  databaseUrl: string
  projectId: string
  projectName: string
  subject: string
  turnId: string
}) {
  if (
    !['localhost', '127.0.0.1', '[::1]'].includes(new URL(input.databaseUrl).hostname) ||
    !['Desktop stop ', 'Desktop plan failure '].some((prefix) =>
      input.projectName.startsWith(prefix)
    )
  ) {
    throw new Error('Turn audit requires a loopback test project')
  }
  const projectId = ProjectIdSchema.parse(input.projectId)
  const subject = SubjectSchema.parse(input.subject)
  const turnId = TurnIdSchema.parse(input.turnId)
  const pool = new Pool({
    connectionString: input.databaseUrl,
    max: 1,
    connectionTimeoutMillis: 5000
  })
  try {
    const project = await pool.query(
      `SELECT t.id FROM project_assistant.turns t JOIN project_assistant.projects p ON p.id=t.project_id
       WHERE p.id=$1 AND p.owner_subject=$2 AND p.name=$3 AND t.id=$4 AND t.requested_by=$2`,
      [projectId, subject, input.projectName, turnId]
    )
    if (project.rowCount !== 1) {
      throw new Error('Turn audit project did not match')
    }
    const attempts = await pool.query(
      `SELECT id,turn_id AS "turnId",number::float8,state,usage
       FROM project_assistant.generation_attempts WHERE turn_id=$1 ORDER BY number LIMIT 10`,
      [turnId]
    )
    const events = await pool.query(
      `SELECT 1 AS "contractVersion",turn_id AS "turnId",attempt_id AS "attemptId",sequence::float8,event
       FROM project_assistant.turn_events WHERE turn_id=$1 ORDER BY sequence LIMIT 5001`,
      [turnId]
    )
    if (events.rows.length > 5000) {
      throw new Error('Turn audit event limit exceeded')
    }
    return {
      attempts: z.array(AttemptSchema).parse(attempts.rows),
      events: z.array(TurnEventSchema).parse(events.rows)
    }
  } finally {
    await pool.end()
  }
}
