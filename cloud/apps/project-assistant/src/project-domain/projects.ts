import { randomUUID } from 'node:crypto'
import {
  OperationSchemas,
  ProjectSchema,
  type Identity,
  type OperationInput,
  type ProjectId
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { fail, parseCommand } from './domain-error.js'
import { MaximumPositionSchema, ProjectRowsSchema, projectColumns } from './domain-rows.js'
import { nextPageCursor, readPageCursor } from './page-cursor.js'
import { requireProject } from './project-access.js'
import { withOperationReceipt } from './operation-receipts.js'

export type ProjectChangeRecorder = (input: {
  client: PoolClient
  projectId: ProjectId
  kind: 'project' | 'conversation'
}) => Promise<void>

export type ArchiveGuard = (input: { client: PoolClient; projectId: ProjectId }) => Promise<void>

export async function listProjects(
  client: PoolClient,
  identity: Identity,
  input: OperationInput<'listProjects'>
) {
  const page = parseCommand(OperationSchemas.listProjects.input, input)
  await lockProjectList(client, identity)
  const scope = { kind: 'projects', subject: identity.subject, scope: 'account' } as const
  const cursor = readPageCursor({ ...scope, cursor: page.cursor })
  const maximum =
    cursor?.upper ??
    MaximumPositionSchema.parse(
      (
        await client.query<Record<string, unknown>>(
          `SELECT COALESCE(MAX(p.position), 0) AS maximum FROM project_assistant.projects p
     JOIN project_assistant.project_members pm ON pm.project_id = p.id WHERE pm.subject = $1 AND pm.status = 'active'`,
          [identity.subject]
        )
      ).rows[0]
    ).maximum
  const rows = ProjectRowsSchema.parse(
    (
      await client.query<Record<string, unknown>>(
        `SELECT ${projectColumns}${page.includeRepositories ? ', p.repositories' : ''}
         ${page.includeChangeSequence ? ', COALESCE((SELECT sequence FROM project_assistant.project_change_counters WHERE project_id=p.id),0)::float8 AS "changeSequence"' : ''} FROM project_assistant.projects p
     JOIN project_assistant.project_members pm ON pm.project_id = p.id
     WHERE pm.subject = $1 AND pm.status = 'active' AND p.position > $2 AND p.position <= $3
     ORDER BY p.position LIMIT $4`,
        [identity.subject, cursor?.after ?? 0, maximum, page.limit + 1]
      )
    ).rows
  )
  const items = rows.slice(0, page.limit)
  const last = items.at(-1)
  return {
    items: items.map(({ position: _, checkout, ...project }) =>
      ProjectSchema.parse(page.includeCheckout ? { ...project, checkout } : project)
    ),
    nextCursor:
      rows.length > page.limit && last
        ? nextPageCursor({ ...scope, after: last.position, upper: maximum })
        : null
  }
}

export async function createProject(
  client: PoolClient,
  identity: Identity,
  input: OperationInput<'createProject'>,
  recordChange?: ProjectChangeRecorder
) {
  const command = parseCommand(OperationSchemas.createProject.input, input)
  return withOperationReceipt({
    client,
    subject: identity.subject,
    requestId: command.requestId,
    operation: 'createProject',
    payload: command,
    response: ProjectSchema,
    authorizeReplay: async (project) => {
      await requireProject({ client, identity, projectId: project.id })
    },
    execute: async () => {
      await lockProjectList(client, identity)
      const id = randomUUID()
      await client.query(
        'INSERT INTO project_assistant.projects(id, owner_subject, name, description) VALUES ($1, $2, $3, $4)',
        [id, identity.subject, command.name, command.description]
      )
      await client.query(
        "INSERT INTO project_assistant.project_members(project_id, subject, role) VALUES ($1, $2, 'owner')",
        [id, identity.subject]
      )
      const rows = ProjectRowsSchema.parse(
        (
          await client.query<Record<string, unknown>>(
            `SELECT ${projectColumns} FROM project_assistant.projects p WHERE p.id = $1`,
            [id]
          )
        ).rows
      )
      const first = rows[0]
      if (!first) fail('service-unavailable')
      const { position: _, checkout: _checkout, ...project } = first
      const result = ProjectSchema.parse(project)
      await recordChange?.({ client, projectId: result.id, kind: 'project' })
      return result
    }
  })
}

export async function updateProject(
  client: PoolClient,
  identity: Identity,
  input: OperationInput<'updateProject'>,
  assertProjectCanArchive: ArchiveGuard,
  recordChange?: ProjectChangeRecorder
) {
  const command = parseCommand(OperationSchemas.updateProject.input, input)
  return withOperationReceipt({
    client,
    subject: identity.subject,
    requestId: command.requestId,
    operation: 'updateProject',
    payload: command,
    response: ProjectSchema,
    authorizeReplay: async () => {
      const current = await requireProject({ client, identity, projectId: command.projectId })
      if (current.owner !== identity.subject) fail('not-found')
    },
    execute: async () => {
      const project = await requireProject({ client, identity, projectId: command.projectId })
      if (project.owner !== identity.subject) fail('not-found')
      if (project.revision !== command.expectedRevision) fail('version-conflict', project.revision)
      if (
        command.change.kind !== 'restore' &&
        command.change.kind !== 'archive' &&
        project.status === 'archived'
      )
        fail('project-archived')
      if (command.change.kind === 'archive')
        await assertProjectCanArchive({ client, projectId: project.id })
      const name = command.change.kind === 'rename' ? command.change.name : project.name
      const status =
        command.change.kind === 'archive'
          ? 'archived'
          : command.change.kind === 'restore'
            ? 'active'
            : project.status
      await client.query(
        'UPDATE project_assistant.projects SET name = $2, status = $3, checkout = $4, repositories = COALESCE($5::text[], repositories), revision = revision + 1, updated_at = clock_timestamp() WHERE id = $1',
        [
          project.id,
          name,
          status,
          command.change.kind === 'checkout' ? command.change.checkout : project.checkout,
          command.change.kind === 'repositories' ? command.change.repositories : null
        ]
      )
      const {
        position: _,
        checkout,
        ...updated
      } = await requireProject({
        client,
        identity,
        projectId: project.id
      })
      const result = ProjectSchema.parse(
        command.change.kind === 'repositories'
          ? { ...updated, checkout, repositories: command.change.repositories }
          : command.change.kind === 'checkout'
            ? { ...updated, checkout }
            : updated
      )
      await recordChange?.({ client, projectId: result.id, kind: 'project' })
      return result
    }
  })
}

async function lockProjectList(client: PoolClient, identity: Identity) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `project-assistant:projects:${identity.subject}`
  ])
}
