import { isDeepStrictEqual } from 'node:util'
import {
  ContextVersionSchema,
  ContextPatchSchema,
  OperationSchemas,
  type ContextPatch,
  type ContextVersion,
  type Identity,
  type OperationInput,
  type ProjectId
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { projectVisibleContext, type ContextAudience } from './context-visibility.js'
import { fail, parseCommand } from '../project-domain/domain-error.js'
import { withOperationReceipt } from '../project-domain/operation-receipts.js'
import { requireProject } from '../project-domain/project-access.js'
import { assertContextSources, patchContextEntries } from './context-patch.js'

export type ContextChangeRecorder = (input: {
  client: PoolClient
  projectId: ProjectId
  kind: 'context'
}) => Promise<void>
type ContextTransaction = { client: PoolClient; identity: Identity; projectId: ProjectId }
const VersionRowSchema = z.object({ payload: ContextVersionSchema })

async function readStoredContext(input: ContextTransaction & { version?: number }) {
  const project = await requireProject({ ...input, lock: 'shared' })
  const rows = await input.client.query<Record<string, unknown>>(
    'SELECT payload FROM project_assistant.context_versions WHERE project_id = $1 AND version = $2',
    [input.projectId, input.version ?? project.contextVersion]
  )
  if (rows.rows.length !== 1) fail('not-found')
  return VersionRowSchema.parse(rows.rows[0]).payload
}

export async function getContextVersion(input: ContextAudience & { version?: number }) {
  return projectVisibleContext(input, await readStoredContext(input))
}

async function commitVersion(
  input: ContextTransaction & {
    previous: ContextVersion
    entries: ContextVersion['entries']
    change: ContextVersion['change']
    recordChange?: ContextChangeRecorder
  }
) {
  const next = ContextVersionSchema.parse({
    projectId: input.projectId,
    version: input.previous.version + 1,
    entries: input.entries,
    actor: input.identity.subject,
    createdAt: new Date().toISOString(),
    change: input.change
  })
  await input.client.query(
    'INSERT INTO project_assistant.context_versions(project_id, version, payload) VALUES ($1, $2, $3)',
    [input.projectId, next.version, JSON.stringify(next)]
  )
  await input.client.query(
    'UPDATE project_assistant.projects SET context_version = $2, updated_at = clock_timestamp() WHERE id = $1',
    [input.projectId, next.version]
  )
  await input.recordChange?.({ client: input.client, projectId: input.projectId, kind: 'context' })
  return next
}

// P05 validates its claim before calling this inside the same transaction.
export async function applyContextPatch(
  input: ContextAudience & {
    expectedVersion: number
    patch: ContextPatch
    recordChange?: ContextChangeRecorder
  }
) {
  const patch = parseCommand(ContextPatchSchema, input.patch)
  await requireProject({ ...input, write: true })
  const current = await readStoredContext(input)
  if (current.version !== input.expectedVersion) fail('version-conflict', current.version)
  const touched = new Set(
    patch.flatMap((change) => (change.kind === 'add' ? [] : [change.entryId]))
  )
  await assertContextSources({
    ...input,
    sources: [
      ...patch.map((change) => change.source),
      ...current.entries.filter((entry) => touched.has(entry.id)).map((entry) => entry.source)
    ]
  })
  return commitVersion({
    ...input,
    previous: current,
    entries: patchContextEntries(current, patch),
    change: { kind: 'patch', operations: patch }
  })
}

export async function patchContext(input: {
  client: PoolClient
  identity: Identity
  input: OperationInput<'patchContext'>
  recordChange?: ContextChangeRecorder
}) {
  const command = parseCommand(OperationSchemas.patchContext.input, input.input)
  const result = await withOperationReceipt({
    client: input.client,
    subject: input.identity.subject,
    requestId: command.requestId,
    operation: 'patchContext',
    payload: command,
    response: ContextVersionSchema,
    authorizeReplay: async () => {
      await requireProject({ ...input, projectId: command.projectId })
    },
    execute: () => applyContextPatch({ ...input, ...command })
  })
  return projectVisibleContext({ ...input, projectId: command.projectId }, result)
}

export async function restoreContext(input: {
  client: PoolClient
  identity: Identity
  input: OperationInput<'restoreContext'>
  recordChange?: ContextChangeRecorder
}) {
  const command = parseCommand(OperationSchemas.restoreContext.input, input.input)
  const transaction = { ...input, projectId: command.projectId }
  const result = await withOperationReceipt({
    client: input.client,
    subject: input.identity.subject,
    requestId: command.requestId,
    operation: 'restoreContext',
    payload: command,
    response: ContextVersionSchema,
    authorizeReplay: async () => {
      await requireProject(transaction)
    },
    execute: async () => {
      await requireProject({ ...transaction, write: true })
      const current = await readStoredContext(transaction)
      if (current.version !== command.expectedVersion) fail('version-conflict', current.version)
      const restored = await readStoredContext({ ...transaction, version: command.fromVersion })
      const visibleCurrent = await projectVisibleContext(transaction, current)
      const visibleRestored = await projectVisibleContext(transaction, restored)
      const hidden = (all: ContextVersion, visible: ContextVersion) => {
        const ids = new Set(visible.entries.map((entry) => entry.id))
        return all.entries.filter((entry) => !ids.has(entry.id))
      }
      if (!isDeepStrictEqual(hidden(current, visibleCurrent), hidden(restored, visibleRestored)))
        fail('not-found')
      return commitVersion({
        ...transaction,
        previous: current,
        entries: restored.entries,
        change: { kind: 'restore', fromVersion: restored.version }
      })
    }
  })
  return projectVisibleContext(transaction, result)
}
