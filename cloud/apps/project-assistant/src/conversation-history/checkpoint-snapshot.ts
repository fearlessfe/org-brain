import { z } from 'zod'
import {
  PlanVersionSchema,
  WorkspaceRepositoryItemSchema,
  type Identity,
  type Snapshot
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { fail } from '../project-domain/domain-error.js'
import { readPlanVersion } from '../project-domain/plans.js'
import {
  snapshotInput,
  CONTINUATION_TEMPLATE_VERSION,
  LEGACY_CONTINUATION_TEMPLATE_VERSION,
  type SnapshotRepositoryItem
} from '../project-context/snapshot-input.js'
import { CheckpointSchema } from './checkpoint-contract.js'
import { longConversationEnabled, readConversationContinuation } from './conversation-history.js'
import {
  CONTINUATION_PLAN_TEMPLATE,
  LEGACY_CONTINUATION_PLAN_TEMPLATE,
  planModelInput
} from '../project-domain/plan-input.js'

const CONTINUATION_CHAT_TEMPLATES = new Set<string>([
  CONTINUATION_TEMPLATE_VERSION,
  LEGACY_CONTINUATION_TEMPLATE_VERSION
])
const CONTINUATION_PLAN_TEMPLATES = new Set<string>([
  CONTINUATION_PLAN_TEMPLATE,
  LEGACY_CONTINUATION_PLAN_TEMPLATE
])

const SnapshotEmbeddedRepositoryItemSchema = WorkspaceRepositoryItemSchema.pick({
  repositoryId: true,
  name: true,
  description: true,
  defaultBranch: true,
  roleHint: true
}).strict()

function hasEmbeddedCheckpointKey(value: unknown): boolean {
  return Boolean(
    z.object({ conversationCheckpoint: z.unknown() }).safeParse(value).success &&
      value &&
      Object.hasOwn(value, 'conversationCheckpoint')
  )
}

export async function verifyCheckpointSnapshot(input: {
  client: PoolClient
  identity: Identity
  snapshot: Snapshot
  projectName: string
  secretInteractions?: boolean
}) {
  const { snapshot } = input
  let data: unknown
  try {
    data = JSON.parse(snapshot.input.messages[0]?.content ?? '')
  } catch {
    data = null
  }
  const block = z
    .object({
      conversationCheckpoint: CheckpointSchema.nullable(),
      repositories: z.array(SnapshotEmbeddedRepositoryItemSchema).max(100).optional()
    })
    .safeParse(data)
  const isPlan = CONTINUATION_PLAN_TEMPLATES.has(snapshot.input.templateVersion)
  const isContinuation = CONTINUATION_CHAT_TEMPLATES.has(snapshot.input.templateVersion) || isPlan
  if (!isContinuation) {
    for (const msg of snapshot.input.messages) {
      let parsed: unknown
      try {
        parsed = JSON.parse(msg.content)
      } catch {
        parsed = null
      }
      if (hasEmbeddedCheckpointKey(parsed)) fail('invalid-input')
    }
    return null
  }
  if (!block.success) fail('invalid-input')
  const access = { ...input, conversationId: snapshot.currentMessage.conversationId }
  if (!(await longConversationEnabled(access))) fail('unsupported-capability')
  const source = await readConversationContinuation({
    ...access,
    beforeSequence: snapshot.currentMessage.sequence,
    checkpointId: block.data.conversationCheckpoint?.id ?? null
  })
  let history = source.history
  for (const turnId of source.coveredTailTurnIds) {
    if (JSON.stringify(history) === JSON.stringify(snapshot.history)) break
    history = history.filter((message) => message.turnId !== turnId)
  }
  if (
    source.hasMore ||
    JSON.stringify(source.checkpoint) !== JSON.stringify(block.data.conversationCheckpoint) ||
    JSON.stringify(history) !== JSON.stringify(snapshot.history)
  )
    fail('invalid-input')
  const plan =
    snapshot.plan === null
      ? null
      : PlanVersionSchema.parse(
          await readPlanVersion({
            ...input,
            projectId: snapshot.projectId,
            planId: snapshot.plan.planId,
            version: snapshot.plan.version
          })
        )
  if (
    plan &&
    JSON.stringify({ planId: plan.planId, version: plan.version, markdown: plan.markdown }) !==
      JSON.stringify(snapshot.plan)
  )
    fail('invalid-input')
  const thread = await input.client.query<{
    resource_id: string
    secret_interactions: boolean
  }>(
    `SELECT c.resource_id,t.secret_interactions FROM project_assistant.conversations c
     JOIN project_assistant.turns t ON t.conversation_id=c.id
     WHERE t.id=$1`,
    [snapshot.currentMessage.turnId]
  )
  const workspaceAgent =
    thread.rows[0]?.resource_id === `project-assistant:workspace-agent:${snapshot.projectId}`
  // Use the repository catalog frozen at snapshot assembly time so concurrent catalog edits or mixed rolling nodes never fail checkpoint verification.
  const repositoryItems: readonly SnapshotRepositoryItem[] | undefined = block.data.repositories
  const isLegacyV4 =
    snapshot.input.templateVersion === LEGACY_CONTINUATION_TEMPLATE_VERSION ||
    snapshot.input.templateVersion === LEGACY_CONTINUATION_PLAN_TEMPLATE
  const baseInput = snapshotInput({
    projectName: input.projectName,
    context: snapshot.context,
    repositoryItems,
    memory: snapshot.memory,
    history,
    currentMessage: snapshot.currentMessage,
    plan,
    model: snapshot.input.model,
    templateVersion: isLegacyV4
      ? LEGACY_CONTINUATION_TEMPLATE_VERSION
      : CONTINUATION_TEMPLATE_VERSION,
    outputTokens: snapshot.input.maxOutputTokens,
    workspaceAgent,
    secretInteractions:
      workspaceAgent && Boolean(input.secretInteractions) && thread.rows[0]?.secret_interactions,
    checkpoint: source.checkpoint
  })
  const expected = isPlan ? planModelInput(baseInput) : baseInput
  if (JSON.stringify(expected) !== JSON.stringify(snapshot.input)) fail('invalid-input')
  return source.checkpoint?.id ?? null
}
