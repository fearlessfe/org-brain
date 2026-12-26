import {
  HostCapabilitiesSchema,
  WorkspaceRepositoryItemsSchema,
  type LocalExecutionPreferredAgent,
  type RoomCliIntent,
  type Snapshot
} from '@orca-cloud/project-assistant-contract'
import type { Pool, PoolClient } from 'pg'
import type { GenerationClaim } from '../ports/generation.js'
import type { ModelStreamEvent } from '../ports/model.js'
import { requireClaim } from '../generation/generation-claims.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { recordProjectChange } from '../project-notifications/project-changes.js'
import { DomainError, fail } from './domain-error.js'
import { createLocalDispatchFromTool } from './local-dispatches.js'

function mapRoomCliAgent(agent: string): LocalExecutionPreferredAgent {
  if (agent === 'codex' || agent === 'kimi' || agent === 'claude' || agent === 'pi') {
    return agent
  }
  return 'auto'
}

/**
 * Phase 3b compatibility adapter: routes explicit `@codex` / `@kimi` room CLI commands onto
 * asynchronous `local_agent_dispatches` (retiring the blocking `room_cli_stages` table).
 */
async function createCompatLocalDispatchForRoomCli(
  client: PoolClient,
  claim: GenerationClaim,
  intent: RoomCliIntent,
  snapshot: Snapshot
) {
  const { record } = await requireClaim(client, claim)
  if (record.turn.requestedBy !== claim.identity.subject || record.snapshotId !== snapshot.id) {
    fail('not-found')
  }
  const hosts = await client.query<{ id: string; label: string; capabilities: unknown }>(
    `SELECT h.id, h.label, h.capabilities
     FROM project_assistant.execution_hosts h
     WHERE h.project_id = $1
       AND h.subject = $2
       AND NOT h.revoked
       AND h.expires_at > clock_timestamp()
       AND ($3::uuid IS NULL OR h.id = $3)
       AND ($4::text IS NULL OR h.label = $4)
     ORDER BY h.last_seen DESC NULLS LAST, h.id`,
    [claim.projectId, claim.identity.subject, intent.hostId ?? null, intent.host ?? null]
  )
  const v2Hosts = hosts.rows.filter((row) => {
    const parsed = HostCapabilitiesSchema.safeParse(row.capabilities)
    return parsed.success && parsed.data.dispatchProtocolV2 === true
  })
  if (v2Hosts.length === 0) {
    throw new DomainError({
      code: 'unsupported-capability',
      retryable: true,
      message:
        'No execution host with v2 local dispatch support is available for this project. Open Orca Desktop or upgrade the remote Orca CLI worker.'
    })
  }
  if (v2Hosts.length > 1 && !intent.hostId && !intent.host) {
    throw new DomainError({
      code: 'unsupported-capability',
      retryable: true,
      message: 'Multiple execution hosts match. Specify @host or select a host in the composer.'
    })
  }
  const targetHost = v2Hosts[0]!
  const hostCaps = HostCapabilitiesSchema.parse(targetHost.capabilities)

  const projectRow = (
    await client.query<{ repository_items: unknown }>(
      'SELECT repository_items FROM project_assistant.projects WHERE id = $1 FOR SHARE',
      [claim.projectId]
    )
  ).rows[0]
  if (!projectRow) fail('not-found')
  const items = WorkspaceRepositoryItemsSchema.parse(projectRow.repository_items ?? [])
  const withoutRepository = (items.length === 0 || intent.projectWorkspace === true) && !intent.repositoryId
  if ((intent.temporaryWorkspace || intent.projectWorkspace) && !withoutRepository) {
    throw new DomainError({
      code: 'version-conflict',
      retryable: false,
      message: 'The project repositories changed. Check the target before sending this task again.'
    })
  }
  if (
    (intent.projectWorkspace && !hostCaps.projectWorkspace) ||
    (withoutRepository &&
      !intent.stages.every((stage) =>
        hostCaps.temporaryWorkspaceAgents?.some((agent) => agent === stage.agent)
      ))
  ) {
    throw new DomainError({
      code: 'unsupported-capability',
      retryable: false,
      message:
        'The selected computer cannot run this agent without a repository. Update Orca and check that the agent is enabled.'
    })
  }
  const readySet = new Set(hostCaps.readyRepositoryIds ?? [])
  const readyItems = items.filter((item) => readySet.has(item.repositoryId))
  const targetRepo = withoutRepository ? undefined : intent.repositoryId
    ? readyItems.find((item) => item.repositoryId === intent.repositoryId)
    : readyItems.length === 1
      ? readyItems[0]
      : undefined
  if (!targetRepo && !withoutRepository) {
    let message: string
    if (!items.length) {
      message = 'The selected repository no longer belongs to this project.'
    } else if (readyItems.length) {
      message = intent.repositoryId
        ? 'The selected repository is no longer ready. Which available repository should run this task?'
        : 'Multiple repositories are ready. Which repository should run this task?'
    } else {
      message =
        hostCaps.hostKind === 'cli'
          ? 'Map a project repository on the selected worker with --repo <repository-id>=<path>, then retry.'
          : 'Confirm a repository for this project on the selected computer in Orca Desktop, then retry.'
    }
    throw new DomainError({ code: 'unsupported-capability', retryable: false, message })
  }

  const primaryStage = intent.stages[0]
  const combinedPrompt = intent.stages
    .map((stage, idx) =>
      intent.stages.length > 1
        ? `Stage ${idx + 1} (${stage.agent}): ${stage.instruction}`
        : stage.instruction
    )
    .join('\n\n')
  const taskTitle = combinedPrompt.split('\n')[0]?.trim().slice(0, 140) || 'Local CLI task'

  const receipt = await createLocalDispatchFromTool(client, {
    projectId: claim.projectId,
    conversationId: record.turn.conversationId,
    turnId: claim.turnId,
    generationAttemptId: claim.attemptId,
    toolCallId: `room-cli-compat:${claim.attemptId}`,
    identity: claim.identity,
    grant: {
      hostId: targetHost.id,
      preferredAgent: mapRoomCliAgent(primaryStage?.agent ?? 'auto'),
      mode: 'propose-modify',
      includeSharedRoomContext: false
    },
    ...(withoutRepository && {
      folderDelivery: intent.projectWorkspace
        ? ('project-directory' as const)
        : ('temporary-directory' as const)
    }),
    rawProposal: {
      action: 'modify',
      repositoryIds: targetRepo ? [targetRepo.repositoryId] : [],
      taskTitle,
      taskPrompt: combinedPrompt,
      compoundModifyAfterInspect: false
    },
    usesSharedRoomContext: false,
    recordChange: recordProjectChange
  })

  return { hostLabel: targetHost.label, repoName: targetRepo?.name, receipt }
}

export async function* streamRoomCli(
  pool: Pool,
  claim: GenerationClaim,
  intent: RoomCliIntent,
  snapshot: Snapshot
): AsyncGenerator<ModelStreamEvent> {
  let adapted: Awaited<ReturnType<typeof createCompatLocalDispatchForRoomCli>>
  try {
    adapted = await domainTransaction(pool, (client) =>
      createCompatLocalDispatchForRoomCli(client, claim, intent, snapshot)
    )
  } catch (error) {
    if (!(error instanceof DomainError)) throw error
    yield { kind: 'error', error: error.detail }
    return
  }

  yield {
    kind: 'delta',
    text: intent.projectWorkspace
      ? `Confirm the dispatch below to run on **${adapted.hostLabel}**. Files in this project folder are kept for future tasks on this computer.`
      : !adapted.repoName
        ? `Confirm the dispatch below to run on **${adapted.hostLabel}** in an empty temporary directory. The agent’s reply will appear here. Temporary files are removed after the task.`
        : `Created local dispatch proposal for **${adapted.repoName}** on **${adapted.hostLabel}** ` +
          `(status: \`${adapted.receipt.status}\`). Confirm the dispatch card below to run it asynchronously in an isolated local worktree.`
  }
  yield { kind: 'finished', reason: 'complete', usage: { inputTokens: 0, outputTokens: 0 } }
}
