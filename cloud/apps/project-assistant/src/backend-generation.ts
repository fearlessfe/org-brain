import { randomUUID } from 'node:crypto'
import { ConversationSchema, type MemoryRecall } from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import { domainTransaction } from './postgres/domain-transaction.js'
import { createGenerationRunner } from './generation/generation-runner.js'
import type { GenerationDomain } from './generation/generation-domain.js'
import { authorizeTurn } from './generation/generation-records.js'
import { requireClaim } from './generation/generation-claims.js'
import { readCompletedTurns } from './generation/turn-events.js'
import { createMastraModelPort } from './conversation-agent/mastra-model.js'
import { createContextSnapshotPort } from './project-context/context-snapshot.js'
import { extractTurnContext } from './project-context/context-turn-pipeline.js'
import { getContextVersion } from './project-context/context-versions.js'
import { CONTEXT_TEMPLATE_VERSION } from './project-context/snapshot-input.js'
import { readPlanVersion } from './project-domain/plans.js'
import {
  conversationColumns,
  messageColumns,
  MessageRowsSchema,
  PositionedConversationSchema
} from './project-domain/domain-rows.js'
import { requireProject } from './project-domain/project-access.js'
import { DomainError, domainResult, fail } from './project-domain/domain-error.js'
import type { BackendConfig } from './config.js'
import type { createMemoryRecall } from './project-memory/memory-recall.js'
import { verifyMemoryRecords } from './project-memory/memory-recall.js'
import type { CloudSecrets, CloudSecretToolSession } from './cloud-secrets/credential-domain.js'

type EnabledBackend = Extract<BackendConfig, { kind: 'enabled' }>
export function createBackendGeneration(options: {
  pool: Pool
  domain: GenerationDomain
  config: EnabledBackend
  recall?: ReturnType<typeof createMemoryRecall>
  transport?: typeof fetch
  secrets?: CloudSecrets
}): ReturnType<typeof createGenerationRunner> {
  const workerId = `project-assistant:${randomUUID()}`
  return (input) =>
    domainResult(async () => {
      if (options.config.model.kind !== 'enabled') fail('unsupported-capability')
      const configuration = options.config.model.configuration
      const binding = await domainTransaction(options.pool, async (client) => {
        const { record } = await authorizeTurn({ ...input, client, write: true })
        const rows = await client.query<Record<string, unknown>>(
          `SELECT ${conversationColumns} FROM project_assistant.conversations c WHERE c.id=$1`,
          [record.turn.conversationId]
        )
        const { position: _, ...conversation } = PositionedConversationSchema.parse(rows.rows[0])
        const enabled = await client.query<{ secret_interactions: boolean }>(
          'SELECT secret_interactions FROM project_assistant.turns WHERE id=$1',
          [input.turnId]
        )
        return {
          conversation: ConversationSchema.parse(conversation),
          secretInteractions:
            enabled.rows[0]?.secret_interactions === true &&
            record.turn.mode.kind === 'chat' &&
            conversation.resourceId === `project-assistant:workspace-agent:${record.projectId}`
        }
      })
      const conversation = binding.conversation
      let secretSession: CloudSecretToolSession | undefined
      const model = createMastraModelPort({
        conversation,
        configuration,
        transport: options.transport,
        secretSession: () => secretSession
      })
      const assembler = createContextSnapshotPort({
        conversation,
        secretInteractions: binding.secretInteractions && Boolean(options.secrets),
        model,
        verifyMemoryRecords: (input) =>
          domainTransaction(options.pool, async (client) => {
            await requireProject({ ...input, client })
            return verifyMemoryRecords({ ...input, client })
          }),
        readProject: (input) =>
          domainTransaction(options.pool, (client) => requireProject({ ...input, client })),
        readCompletedTurns: (input) =>
          domainTransaction(options.pool, (client) => readCompletedTurns({ ...input, client })),
        readPlanVersion: (input) =>
          domainTransaction(options.pool, (client) =>
            readPlanVersion({ ...input, projectId: conversation.projectId, client })
          )
      })
      const runner = createGenerationRunner({
        domain: options.domain,
        model,
        workerId,
        leaseMs: options.config.limits.leaseMs,
        prepare: ({ claim, signal }) =>
          domainResult(async () => {
            secretSession = binding.secretInteractions
              ? options.secrets?.forClaim(claim)
              : undefined
            const readSource = () =>
              domainTransaction(options.pool, async (client) => {
                const { record } = await requireClaim(client, claim)
                const currentMessage = MessageRowsSchema.parse(
                  (
                    await client.query<Record<string, unknown>>(
                      `SELECT ${messageColumns} FROM project_assistant.messages m
             JOIN project_assistant.conversation_participants cp ON cp.id=m.participant_id WHERE m.id=$1`,
                      [record.turn.messageId]
                    )
                  ).rows
                )[0]
                if (!currentMessage) fail('not-found')
                const context = await getContextVersion({
                  client,
                  identity: claim.identity,
                  projectId: claim.projectId
                })
                const history = await readCompletedTurns({
                  client,
                  identity: claim.identity,
                  conversationId: conversation.id,
                  contextVersion: context.version,
                  beforeSequence: currentMessage.sequence,
                  limit: 100
                })
                const plan =
                  record.turn.mode.kind === 'revise-plan'
                    ? await readPlanVersion({
                        client,
                        identity: claim.identity,
                        projectId: claim.projectId,
                        planId: record.turn.mode.planId,
                        version: record.turn.mode.expectedPlanVersion
                      })
                    : null
                const effects = await client.query(
                  'SELECT 1 FROM project_assistant.generation_effects WHERE turn_id=$1 LIMIT 1',
                  [claim.turnId]
                )
                return {
                  context,
                  currentMessage,
                  history,
                  plan,
                  extracted: effects.rows.length > 0
                }
              })
            const initial = await readSource()
            if (!initial.extracted)
              await extractTurnContext({
                claim,
                context: initial.context,
                message: initial.currentMessage,
                model,
                domain: options.domain,
                signal
              })
            const source = await readSource()
            let memory: MemoryRecall = { kind: 'degraded', reason: 'unsupported', records: [] }
            if (options.recall) {
              const recalled = await options.recall.query({
                identity: claim.identity,
                projectId: claim.projectId,
                text: source.currentMessage.text.trim().slice(0, 2048),
                limit: 20,
                signal
              })
              if (recalled.kind === 'error') throw new DomainError(recalled.error)
              memory = recalled.value
            }
            const result = await assembler.assemble({
              ...source,
              memory,
              identity: claim.identity,
              projectId: claim.projectId,
              attemptId: claim.attemptId,
              model: configuration.model,
              templateVersion: CONTEXT_TEMPLATE_VERSION,
              budget: {
                inputTokens: options.config.limits.inputTokens,
                contextTokens: options.config.limits.contextTokens,
                outputTokens: options.config.limits.outputTokens
              },
              signal
            })
            if (result.kind === 'error') throw new DomainError(result.error)
            return result.value
          })
      })
      const result = await runner(input)
      if (result.kind === 'error') throw new DomainError(result.error)
      return result.value
    })
}
