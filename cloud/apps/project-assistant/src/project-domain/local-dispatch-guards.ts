import {
  HostCapabilitiesSchema,
  RepositoryIdentityBindingSchema,
  WorkspaceRepositoryItemsSchema,
  type LocalDispatchAction,
  type LocalDispatchExecutionPolicy,
  type LocalDispatchGitDelivery,
  type LocalDispatchResultVisibility,
  type LocalExecutionPreferredAgent,
  type RepositoryIdentityBinding
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { fail, failWithMessage } from './domain-error.js'
import {
  computeLocalDispatchProposalHash,
  type LocalExecutionFallbackReason
} from './local-dispatch-proposal.js'

export const MAX_ACTIVE_DISPATCHES_PER_HOST = 5
export const MAX_ACTIVE_DISPATCHES_PER_MEMBER = 10

const UNSUPPORTED_LEGACY_HOST_MESSAGE =
  'Selected execution host uses legacy CLI protocol and does not support asynchronous v2 local dispatch; upgrade the host or use Orca Desktop.'

export async function lookupOwnedExecutionHost(
  client: PoolClient,
  input: { projectId: string; hostId: string; subject: string }
): Promise<{ revoked: boolean; live: boolean; supportsDispatchV2: boolean } | null> {
  const host = (
    await client.query<{
      subject: string
      revoked: boolean
      live: boolean
      capabilities: unknown
    }>(
      `SELECT subject, revoked, (expires_at > clock_timestamp()) AS live, capabilities
       FROM project_assistant.execution_hosts
       WHERE id = $1 AND project_id = $2`,
      [input.hostId, input.projectId]
    )
  ).rows[0]
  if (!host) return null
  if (host.subject !== input.subject) fail('forbidden')
  const caps = HostCapabilitiesSchema.safeParse(host.capabilities)
  return {
    revoked: host.revoked,
    live: host.live,
    supportsDispatchV2: caps.success && caps.data.dispatchProtocolV2 === true
  }
}

export async function assertHostSupportsDispatchV2(
  client: PoolClient,
  input: { projectId: string; hostId: string; subject: string }
): Promise<void> {
  const host = await lookupOwnedExecutionHost(client, input)
  if (!host || !host.live) failWithMessage('not-found', 'Selected execution host is unavailable')
  if (host.revoked) fail('host-revoked')
  if (!host.supportsDispatchV2) {
    failWithMessage('unsupported-capability', UNSUPPORTED_LEGACY_HOST_MESSAGE)
  }
}

export async function resolveLocalExecutionGrantHost(
  client: PoolClient,
  input: { projectId: string; hostId: string; subject: string }
): Promise<{ ok: true } | { ok: false; fallbackReason: LocalExecutionFallbackReason }> {
  const host = await lookupOwnedExecutionHost(client, input)
  if (!host || host.revoked || !host.live) {
    return { ok: false, fallbackReason: host?.revoked ? 'host-revoked' : 'host-unavailable' }
  }
  if (!host.supportsDispatchV2) {
    failWithMessage('unsupported-capability', UNSUPPORTED_LEGACY_HOST_MESSAGE)
  }
  return { ok: true }
}

export async function resolveAndVerifyProjectRepositoryBindings(
  client: PoolClient,
  projectId: string,
  repositoryIds: readonly string[],
  allowedRepositoryIds?: readonly string[],
  folderDelivery?: 'project-directory' | 'temporary-directory'
): Promise<{
  bindings: RepositoryIdentityBinding[]
  projectStatus: string
  projectRevision: number
}> {
  if (repositoryIds.length !== (folderDelivery ? 0 : 1)) {
    failWithMessage('invalid-input', 'Local dispatches currently support a single repository only')
  }
  const uniqueIds = [...new Set(repositoryIds)]
  if (uniqueIds.length !== repositoryIds.length) {
    failWithMessage('invalid-input', 'Duplicate repositoryIds in dispatch proposal')
  }
  if (allowedRepositoryIds !== undefined) {
    const allowedSet = new Set(allowedRepositoryIds)
    for (const id of repositoryIds) {
      if (!allowedSet.has(id)) {
        failWithMessage('forbidden', 'Proposed repository is outside the allowed repository grant')
      }
    }
  }
  const row = (
    await client.query<{
      status: string
      revision: string | number
      repository_items: unknown
    }>(
      `SELECT status, revision, repository_items
       FROM project_assistant.projects
       WHERE id = $1`,
      [projectId]
    )
  ).rows[0]
  if (!row) fail('not-found')
  const projectRevision = Number(row.revision)
  const items = WorkspaceRepositoryItemsSchema.parse(row.repository_items ?? [])
  if (folderDelivery === 'temporary-directory' && items.length !== 0) {
    failWithMessage('version-conflict', 'This project now has repositories. Check the task target.')
  }
  const byId = new Map(items.map((item) => [item.repositoryId, item]))
  const bindings: RepositoryIdentityBinding[] = []
  for (const repoId of repositoryIds) {
    const found = byId.get(repoId)
    if (!found) {
      failWithMessage('invalid-input', `Repository ${repoId} does not belong to this project`)
    }
    bindings.push(
      RepositoryIdentityBindingSchema.parse({
        repositoryId: found.repositoryId,
        canonicalCloneKey: found.canonicalCloneKey,
        repositoryName: found.name,
        projectRevision
      })
    )
  }
  return { bindings, projectStatus: row.status, projectRevision }
}

/** Re-verifies bound canonicalCloneKey and full canonical proposalHash at confirm/claim/retry; projectRevision is carried through, not compared. */
export async function assertBoundRepositoryIdentityUnchanged(
  client: PoolClient,
  projectId: string,
  expectedBindings: readonly RepositoryIdentityBinding[],
  proposalCheck?: {
    storedProposalHash: string
    action: LocalDispatchAction
    executionPolicy: LocalDispatchExecutionPolicy
    repositoryIds: readonly string[]
    hostId: string
    preferredAgent: LocalExecutionPreferredAgent
    taskTitle: string
    taskPrompt: string
    gitDelivery: LocalDispatchGitDelivery
    resultVisibility: LocalDispatchResultVisibility
  }
): Promise<void> {
  const row = (
    await client.query<{ status: string; revision: string | number; repository_items: unknown }>(
      'SELECT status, revision, repository_items FROM project_assistant.projects WHERE id = $1 FOR SHARE',
      [projectId]
    )
  ).rows[0]
  if (!row) fail('not-found')
  if (row.status === 'archived') fail('project-archived')
  const items = WorkspaceRepositoryItemsSchema.parse(row.repository_items ?? [])
  const byId = new Map(items.map((item) => [item.repositoryId, item]))
  const liveBindings: RepositoryIdentityBinding[] = []
  for (const expected of expectedBindings) {
    const current = byId.get(expected.repositoryId)
    if (!current || current.canonicalCloneKey !== expected.canonicalCloneKey) {
      failWithMessage(
        'version-conflict',
        'Repository identity changed after proposal creation; create a new dispatch proposal'
      )
    }
    liveBindings.push({
      repositoryId: current.repositoryId,
      canonicalCloneKey: current.canonicalCloneKey,
      repositoryName: current.name,
      projectRevision: expected.projectRevision
    })
  }
  if (proposalCheck) {
    const recomputedHash = computeLocalDispatchProposalHash({
      repositoryKeys: liveBindings,
      action: proposalCheck.action,
      executionPolicy: proposalCheck.executionPolicy,
      repositoryIds: proposalCheck.repositoryIds,
      hostId: proposalCheck.hostId,
      preferredAgent: proposalCheck.preferredAgent,
      taskTitle: proposalCheck.taskTitle,
      taskPrompt: proposalCheck.taskPrompt,
      gitDelivery: proposalCheck.gitDelivery,
      resultVisibility: proposalCheck.resultVisibility
    })
    if (recomputedHash !== proposalCheck.storedProposalHash) {
      failWithMessage(
        'version-conflict',
        'Proposal hash no longer matches current repository identity; create a new dispatch proposal'
      )
    }
  }
}

export async function assertDispatchQuotasAvailable(
  client: PoolClient,
  input: { projectId: string; hostId: string; subject: string }
): Promise<void> {
  const lockKeys = [
    `local-dispatch-quota:host:${input.projectId}:${input.hostId}`,
    `local-dispatch-quota:member:${input.projectId}:${input.subject}`
  ].sort()
  for (const key of lockKeys) {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key])
  }
  const activeStatuses = [
    'queued',
    'claimed',
    'starting',
    'running',
    'awaiting-approval',
    'awaiting-input',
    'recovery-pending'
  ]
  const counts = (
    await client.query<{ host_count: string; member_count: string }>(
      `SELECT
         COUNT(*) FILTER (WHERE host_id = $2)::text AS host_count,
         COUNT(*) FILTER (WHERE requested_by = $3)::text AS member_count
       FROM project_assistant.local_agent_dispatches
       WHERE project_id = $1
         AND status = ANY($4::text[])`,
      [input.projectId, input.hostId, input.subject, activeStatuses]
    )
  ).rows[0]
  if (Number(counts?.host_count ?? 0) >= MAX_ACTIVE_DISPATCHES_PER_HOST) {
    failWithMessage('quota-exceeded', 'Host active dispatch queue limit reached')
  }
  if (Number(counts?.member_count ?? 0) >= MAX_ACTIVE_DISPATCHES_PER_MEMBER) {
    failWithMessage('quota-exceeded', 'Member active dispatch queue limit reached')
  }
}
