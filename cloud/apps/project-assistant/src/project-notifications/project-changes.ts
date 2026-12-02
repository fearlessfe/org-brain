import {
  ProjectChangeSchema,
  ProjectChangePageSchema,
  WatchProjectSchema,
  type Identity,
  type ProjectChange,
  type ProjectId
} from '@orca-cloud/project-assistant-contract'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { requireProject } from '../project-domain/project-access.js'
import { domainResult, fail, parseCommand } from '../project-domain/domain-error.js'
import { domainTransaction } from '../postgres/domain-transaction.js'

export async function recordProjectChange(input: {
  client: PoolClient
  projectId: ProjectId
  kind: ProjectChange['kind']
}): Promise<void> {
  const project = await input.client.query(
    'SELECT id FROM project_assistant.projects WHERE id = $1 FOR UPDATE',
    [input.projectId]
  )
  if (project.rowCount !== 1) fail('not-found')
  await input.client.query(
    `WITH next AS (
       INSERT INTO project_assistant.project_change_counters(project_id, sequence) VALUES ($1, 1)
       ON CONFLICT (project_id) DO UPDATE
         SET sequence = project_assistant.project_change_counters.sequence + 1
       RETURNING project_id, sequence
     ) INSERT INTO project_assistant.project_changes(project_id, sequence, kind)
       SELECT project_id, sequence, $2 FROM next`,
    [input.projectId, input.kind]
  )
}

export function createProjectNotifications(options: { pool: Pool }) {
  return {
    read(args: { identity: Identity; input: unknown }) {
      return domainResult(() =>
        domainTransaction(options.pool, async (client) => {
          const input = parseCommand(WatchProjectSchema, args.input)
          await requireProject({
            client,
            identity: args.identity,
            projectId: input.projectId,
            lock: 'shared'
          })
          const head = await client.query<Record<string, unknown>>(
            `SELECT COALESCE((SELECT sequence FROM project_assistant.project_change_counters
               WHERE project_id = $1), 0)::text AS sequence`,
            [input.projectId]
          )
          const latest = z
            .object({ sequence: z.coerce.number().int().nonnegative().safe() })
            .parse(head.rows[0]).sequence
          if (input.after > latest) fail('cursor-expired')
          const changes = await client.query<Record<string, unknown>>(
            `SELECT project_id AS "projectId", sequence::float8 AS sequence, kind
             FROM project_assistant.project_changes
             WHERE project_id = $1 AND sequence > $2 ORDER BY sequence LIMIT 101`,
            [input.projectId, input.after]
          )
          const items = changes.rows.slice(0, 100).map((row) => ProjectChangeSchema.parse(row))
          if (items.some((item, index) => item.sequence !== input.after + index + 1))
            fail('cursor-expired')
          if (items.length === 0 && input.after !== latest) fail('cursor-expired')
          return ProjectChangePageSchema.parse({ items, hasMore: changes.rows.length > 100 })
        })
      )
    }
  }
}
export type ProjectNotifications = ReturnType<typeof createProjectNotifications>
