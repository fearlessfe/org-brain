import { randomUUID } from 'node:crypto'
import {
  OperationSchemas,
  ProjectSchema,
  WorkspaceRepositoryItemsSchema,
  type Identity,
  type OperationInput,
  type ProjectId
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { fail, parseCommand } from './domain-error.js'
import { MaximumPositionSchema, ProjectRowsSchema, projectColumns } from './domain-rows.js'
import { nextPageCursor, readPageCursor } from './page-cursor.js'
import { requireProject, requireProjectMember, requireProjectRole } from './project-access.js'
import { withOperationReceipt } from './operation-receipts.js'
import {
  normalizeRepositoryItems,
  reconcileRepositoryUrlsIntoItems
} from './repository-items.js'

const ProjectRepositoryCatalogRowSchema = z.object({
  revision: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  repositoryItems: WorkspaceRepositoryItemsSchema
})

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
        `SELECT ${projectColumns}${
          page.includeRepositories
            ? `, COALESCE((SELECT array_agg(elem->>'repositoryUrl' ORDER BY ord) FROM jsonb_array_elements(p.repository_items) WITH ORDINALITY AS t(elem, ord)), '{}'::text[]) AS repositories`
            : ''
        }
         ${page.includeRole ? ', pm.role AS "memberRole"' : ''}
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

async function authorizeProjectMutation(
  client: PoolClient,
  identity: Identity,
  projectId: ProjectId,
  repositoriesOnly: boolean
) {
  const { project, role } = await requireProjectMember({ client, identity, projectId })
  if (repositoriesOnly) {
    if (role === 'member') fail('not-found')
  } else if (role !== 'owner') {
    fail(role === 'maintainer' ? 'forbidden' : 'not-found')
  }
  return project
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
      await authorizeProjectMutation(
        client,
        identity,
        command.projectId,
        command.change.kind === 'repositories'
      )
    },
    execute: async () => {
      const project = await authorizeProjectMutation(
        client,
        identity,
        command.projectId,
        command.change.kind === 'repositories'
      )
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
      let nextRepositoryItemsJson: string | null = null
      let projectedRepositories: string[] | null = null
      if (command.change.kind === 'repositories') {
        const existingRows = await client.query<Record<string, unknown>>(
          'SELECT repository_items AS "repositoryItems" FROM project_assistant.projects WHERE id = $1',
          [project.id]
        )
        const existingItems = WorkspaceRepositoryItemsSchema.parse(
          existingRows.rows[0]?.repositoryItems ?? []
        )
        const reconciled = reconcileRepositoryUrlsIntoItems(
          command.change.repositories,
          existingItems
        )
        nextRepositoryItemsJson = JSON.stringify(reconciled)
        projectedRepositories = reconciled.map((item) => item.repositoryUrl)
      }
      await client.query(
        'UPDATE project_assistant.projects SET name = $2, status = $3, checkout = $4, repository_items = COALESCE($5::jsonb, repository_items), revision = revision + 1, updated_at = clock_timestamp() WHERE id = $1',
        [
          project.id,
          name,
          status,
          command.change.kind === 'checkout' ? command.change.checkout : project.checkout,
          nextRepositoryItemsJson
        ]
      )
      const { position: _, checkout, ...updated } = await requireProject({
        client,
        identity,
        projectId: project.id
      })
      const result = ProjectSchema.parse(
        command.change.kind === 'repositories'
          ? { ...updated, checkout, repositories: projectedRepositories ?? command.change.repositories }
          : command.change.kind === 'checkout'
            ? { ...updated, checkout }
            : updated
      )
      await recordChange?.({ client, projectId: result.id, kind: 'project' })
      return result
    }
  })
}

export async function listProjectRepositories(
  client: PoolClient,
  identity: Identity,
  input: OperationInput<'listProjectRepositories'>
) {
  const command = parseCommand(OperationSchemas.listProjectRepositories.input, input)
  await requireProject({ client, identity, projectId: command.projectId, lock: 'shared' })
  const result = await client.query<Record<string, unknown>>(
    `SELECT revision::float8 AS revision, repository_items AS "repositoryItems"
     FROM project_assistant.projects
     WHERE id = $1`,
    [command.projectId]
  )
  const row = ProjectRepositoryCatalogRowSchema.parse(result.rows[0])
  return OperationSchemas.listProjectRepositories.output.parse({
    projectId: command.projectId,
    revision: row.revision,
    items: row.repositoryItems
  })
}

export async function updateProjectRepositoryItems(
  client: PoolClient,
  identity: Identity,
  input: OperationInput<'updateProjectRepositoryItems'>,
  recordChange?: ProjectChangeRecorder
) {
  const command = parseCommand(OperationSchemas.updateProjectRepositoryItems.input, input)
  return withOperationReceipt({
    client,
    subject: identity.subject,
    requestId: command.requestId,
    operation: 'updateProjectRepositoryItems',
    payload: command,
    response: OperationSchemas.updateProjectRepositoryItems.output,
    authorizeReplay: async () => {
      await requireProjectRole({
        client,
        identity,
        projectId: command.projectId,
        roles: ['owner', 'maintainer'],
        denyCode: 'not-found'
      })
    },
    execute: async () => {
      const { project } = await requireProjectRole({
        client,
        identity,
        projectId: command.projectId,
        roles: ['owner', 'maintainer'],
        denyCode: 'not-found'
      })
      if (project.revision !== command.expectedRevision) fail('version-conflict', project.revision)
      if (project.status === 'archived') fail('project-archived')
      const existingRows = await client.query<Record<string, unknown>>(
        'SELECT repository_items AS "repositoryItems" FROM project_assistant.projects WHERE id = $1',
        [project.id]
      )
      const existingItems = WorkspaceRepositoryItemsSchema.parse(
        existingRows.rows[0]?.repositoryItems ?? []
      )
      const normalizedItems = normalizeRepositoryItems(command.items, existingItems)
      const updated = await client.query<Record<string, unknown>>(
        `UPDATE project_assistant.projects
         SET repository_items = $2::jsonb,
             revision = revision + 1,
             updated_at = clock_timestamp()
         WHERE id = $1
         RETURNING revision::float8 AS revision, repository_items AS "repositoryItems"`,
        [project.id, JSON.stringify(normalizedItems)]
      )
      const row = ProjectRepositoryCatalogRowSchema.parse(updated.rows[0])
      const result = OperationSchemas.updateProjectRepositoryItems.output.parse({
        projectId: project.id,
        revision: row.revision,
        items: row.repositoryItems
      })
      await recordChange?.({ client, projectId: project.id, kind: 'project' })
      return result
    }
  })
}

async function lockProjectList(client: PoolClient, identity: Identity) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `project-assistant:projects:${identity.subject}`
  ])
}
