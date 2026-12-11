import { randomUUID } from 'node:crypto'
import {
  ContextVersionSchema,
  MemoryRecallSchema,
  MessageSchema,
  PlanVersionSchema,
  WorkspaceRepositoryItemsSchema,
  isWorkspaceAgentConversation,
  type Conversation,
  SnapshotSchema,
  type ConversationId,
  type Identity,
  type Message,
  type ModelInput,
  type MemoryRecord,
  type Project,
  type PlanId,
  type PlanVersion,
  type ProjectId,
  type WorkspaceRepositoryItem
} from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'
import type { ContextSnapshotPort } from '../ports/context-snapshot.js'
import type { ModelPort } from '../ports/model.js'
import { DomainError, domainResult, fail, parseCommand } from '../project-domain/domain-error.js'
import {
  completedHistory,
  CONTEXT_TEMPLATE_VERSION,
  CONTINUATION_TEMPLATE_VERSION,
  fingerprintModelInput,
  LEGACY_CONTEXT_TEMPLATE_VERSION,
  LEGACY_CONTINUATION_TEMPLATE_VERSION,
  snapshotInput,
  verifiedMemory
} from './snapshot-input.js'
import type { readConversationContinuation } from '../conversation-history/conversation-history.js'

export type CompletedTurnsReader = (input: {
  identity: Identity
  conversationId: ConversationId
  contextVersion: number
  beforeSequence: number
  limit: number
}) => Promise<Message[]>
export type SnapshotProjectReader = (input: {
  identity: Identity
  projectId: ProjectId
}) => Promise<Project>
export type SnapshotRepositoryItemsReader = (input: {
  identity: Identity
  projectId: ProjectId
}) => Promise<WorkspaceRepositoryItem[]>
const BudgetSchema = z
  .object({
    inputTokens: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    contextTokens: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    outputTokens: z.number().int().positive().max(16_000)
  })
  .strict()
  .refine((budget) => budget.contextTokens <= budget.inputTokens)
const CountSchema = z.object({
  tokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  counterVersion: z.string().min(1)
})

export function createContextSnapshotPort(options: {
  conversation?: Conversation
  secretInteractions?: boolean
  model: Pick<ModelPort, 'countTokens'>
  readCompletedTurns: CompletedTurnsReader
  readProject: SnapshotProjectReader
  readRepositoryItems?: SnapshotRepositoryItemsReader
  readContinuation?: (input: {
    identity: Identity
    conversationId: ConversationId
    beforeSequence: number
  }) => Promise<Awaited<ReturnType<typeof readConversationContinuation>> | null>
  verifyMemoryRecords?: (input: {
    identity: Identity
    projectId: ProjectId
    version: number
    records: MemoryRecord[]
  }) => Promise<boolean>
  readPlanVersion?: (input: {
    identity: Identity
    planId: PlanId
    version: number
  }) => Promise<PlanVersion>
}): ContextSnapshotPort {
  return {
    assemble(request) {
      return domainResult(async () => {
        const context = parseCommand(ContextVersionSchema, request.context)
        const currentMessage = parseCommand(MessageSchema, request.currentMessage)
        const history = parseCommand(z.array(MessageSchema).max(1000), request.history)
        const plan = parseCommand(PlanVersionSchema.nullable(), request.plan)
        const budget = parseCommand(BudgetSchema, request.budget)
        let memory = parseCommand(MemoryRecallSchema, request.memory)
        const expectedTemplate = request.continuation
          ? CONTINUATION_TEMPLATE_VERSION
          : CONTEXT_TEMPLATE_VERSION
        const legacyTemplate = request.continuation
          ? LEGACY_CONTINUATION_TEMPLATE_VERSION
          : LEGACY_CONTEXT_TEMPLATE_VERSION
        if (request.templateVersion !== expectedTemplate && request.templateVersion !== legacyTemplate)
          fail('unsupported-capability')
        if (
          context.projectId !== request.projectId ||
          (options.conversation !== undefined &&
            (options.conversation.id !== currentMessage.conversationId ||
              options.conversation.projectId !== request.projectId)) ||
          currentMessage.author.kind !== 'user' ||
          currentMessage.author.subject !== request.identity.subject ||
          history.some((message) => message.conversationId !== currentMessage.conversationId) ||
          (plan !== null && plan.projectId !== request.projectId)
        )
          fail('not-found')
        const checkCancelled = () => {
          if (request.signal.aborted) fail('cancelled')
        }
        checkCancelled()
        const subjects = new Set([request.identity.subject])
        if (memory.kind === 'available' && options.verifyMemoryRecords) {
          if (
            await options.verifyMemoryRecords({
              identity: request.identity,
              projectId: request.projectId,
              version: context.version,
              records: memory.records
            })
          ) {
            for (const record of memory.records)
              for (const source of record.sources) subjects.add(source.subject)
          } else memory = { kind: 'degraded', reason: 'invalid-source', records: [] }
        }
        memory = verifiedMemory(context, subjects, memory, Boolean(options.verifyMemoryRecords))
        if (
          memory.kind === 'available' &&
          !options.verifyMemoryRecords &&
          memory.records.some((record) => record.sources.some((source) => 'kind' in source))
        ) {
          memory = { kind: 'degraded', reason: 'invalid-source', records: [] }
        }
        const project = await options.readProject({
          identity: request.identity,
          projectId: request.projectId
        })
        if (project.id !== request.projectId) fail('not-found')
        if (project.status === 'archived') fail('project-archived')
        if (project.contextVersion !== context.version)
          fail('version-conflict', project.contextVersion)
        const repositoryItems = options.readRepositoryItems
          ? parseCommand(
              WorkspaceRepositoryItemsSchema,
              await options.readRepositoryItems({
                identity: request.identity,
                projectId: request.projectId
              })
            )
          : undefined
        if (plan !== null) {
          if (!options.readPlanVersion) fail('unsupported-capability')
          const storedPlan = parseCommand(
            PlanVersionSchema,
            await options.readPlanVersion({
              identity: request.identity,
              planId: plan.planId,
              version: plan.version
            })
          )
          if (JSON.stringify(storedPlan) !== JSON.stringify(plan)) fail('not-found')
        }
        const continuation = await options.readContinuation?.({
          identity: request.identity,
          conversationId: currentMessage.conversationId,
          beforeSequence: currentMessage.sequence
        })
        if (
          JSON.stringify(request.continuation ?? null) !==
          JSON.stringify(
            continuation
              ? { checkpoint: continuation.checkpoint, hasMore: continuation.hasMore }
              : null
          )
        )
          fail('attempt-conflict')
        if (continuation?.hasMore) fail('input-too-large')
        const eligible =
          continuation?.history ??
          (await options.readCompletedTurns({
            identity: request.identity,
            conversationId: currentMessage.conversationId,
            contextVersion: context.version,
            beforeSequence: currentMessage.sequence,
            limit: 100
          }))
        checkCancelled()
        const turns = completedHistory(
          history,
          parseCommand(z.array(MessageSchema), eligible),
          currentMessage,
          Boolean(continuation)
        )
        if (continuation && JSON.stringify(turns.flat()) !== JSON.stringify(history))
          fail('invalid-input')
        const coveredTail = [...(continuation?.coveredTailTurnIds ?? [])]
        let counterVersion: string | undefined
        const count = async (input: ModelInput) => {
          checkCancelled()
          const result = await options.model.countTokens({ input, signal: request.signal })
          checkCancelled()
          if (result.kind === 'error') throw new DomainError(result.error)
          const value = parseCommand(CountSchema, result.value)
          if (counterVersion !== undefined && counterVersion !== value.counterVersion)
            fail('model-failed')
          counterVersion = value.counterVersion
          return value
        }
        const makeInput = () =>
          snapshotInput({
            projectName: project.name,
            context,
            repositoryItems,
            memory,
            history: turns.flat(),
            currentMessage,
            plan,
            model: request.model,
            templateVersion: request.templateVersion,
            outputTokens: budget.outputTokens,
            secretInteractions: options.secretInteractions,
            checkpoint: request.continuation?.checkpoint,
            workspaceAgent:
              options.conversation !== undefined &&
              isWorkspaceAgentConversation(options.conversation)
          })
        // Count the full context with fixed framing; its hard budget never depends on optional history.
        const contextInput = makeInput()
        contextInput.messages = [
          { role: 'user', content: JSON.stringify({ projectName: project.name, context }) }
        ]
        const contextCount = await count(contextInput)
        if (contextCount.tokens > budget.contextTokens) fail('input-too-large')
        let input = makeInput()
        let counted = await count(input)
        while (counted.tokens > budget.inputTokens) {
          if (memory.kind === 'available' && memory.records.length > 0) {
            memory = { ...memory, records: memory.records.slice(0, -1) }
          } else if (coveredTail.length > 0) {
            const turnId = coveredTail.shift()
            const index = turns.findIndex((turn) => turn[0]?.turnId === turnId)
            if (index >= 0) turns.splice(index, 1)
          } else if (turns.length > 0 && !continuation) turns.shift()
          else fail('input-too-large')
          input = makeInput()
          counted = await count(input)
        }
        checkCancelled()
        return SnapshotSchema.parse({
          id: randomUUID(),
          subject: request.identity.subject,
          projectId: request.projectId,
          attemptId: request.attemptId,
          context,
          memory,
          // Legacy snapshots retain requested history; continuation snapshots retain canonical budgeted turns.
          history: continuation ? turns.flat() : history,
          currentMessage,
          plan:
            plan === null
              ? null
              : { planId: plan.planId, version: plan.version, markdown: plan.markdown },
          input,
          inputFingerprint: fingerprintModelInput(input),
          budget: {
            inputTokens: budget.inputTokens,
            contextTokens: budget.contextTokens,
            countedInputTokens: counted.tokens,
            counterVersion: counted.counterVersion
          }
        })
      })
    }
  }
}
