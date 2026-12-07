import { streamRoomCli } from './project-domain/room-cli-runs.js'
import { addClaimedWorkspaceRepository } from './project-domain/claimed-workspace-repository.js'
import { createWorkspaceRepositoryTool } from './conversation-agent/workspace-repository-tool.js'
import { streamClaimedPiChat } from './generation/pi-chat-stream.js'
import { getContextSnapshot } from './project-context/context-snapshot-store.js'
import { codeGraphSession } from './official-memory/code-graph-bindings.js'
import { createCodeGraphPanel, memoryPanelUrl } from './official-memory/code-graph-panel.js'
import { createCodeGraphTools } from './official-memory/code-graph-tools.js'
import type { UserRequests } from './user-requests/user-requests.js'
import { ensureTencentBinding, type TencentBinding } from './official-memory/workspace-identity.js'
import { visibleTencentRecall } from './official-memory/visible-recall.js'
import { createOfficialModelPort } from './official-memory/model-routing.js'
import type { OfficialMemoryConfiguration } from './official-memory/configuration.js'
import type { OfficialServiceClient } from './official-memory/service-client.js'
import { persistFinalRequest } from './generation/final-request-store.js'
import type { GenerationClaim } from './ports/generation.js'
import { randomUUID } from 'node:crypto'
import { assembleContinuationInput } from './conversation-history/continuation-input.js'
import {
  ConversationSchema,
  type ImageId,
  type ImageMediaType,
  type MemoryRecall,
  type Message
} from '@orca-cloud/project-assistant-contract'
import type { Pool, PoolClient } from 'pg'
import { domainTransaction } from './postgres/domain-transaction.js'
import { createGenerationRunner } from './generation/generation-runner.js'
import type { GenerationDomain } from './generation/generation-domain.js'
import { authorizeTurn } from './generation/generation-records.js'
import { requireClaim } from './generation/generation-claims.js'
import { readCompletedTurns } from './generation/turn-events.js'
import { createContextSnapshotPort } from './project-context/context-snapshot.js'
import { extractTurnContext } from './project-context/context-turn-pipeline.js'
import { getContextVersion } from './project-context/context-versions.js'
import {
  CONTEXT_TEMPLATE_VERSION,
  CONTINUATION_TEMPLATE_VERSION
} from './project-context/snapshot-input.js'
import {
  longConversationEnabled,
  readConversationContinuation
} from './conversation-history/conversation-history.js'
import { loadConversationMessageImages } from './project-domain/messages.js'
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
import type { CloudSecrets, CloudSecretToolSession } from './cloud-secrets/credential-domain.js'

type EnabledBackend = Extract<BackendConfig, { kind: 'enabled' }>
export function createBackendGeneration(options: {
  pool: Pool
  waitForReceipt: (id: string, signal: AbortSignal) => Promise<void>
  domain: GenerationDomain
  config: EnabledBackend
  transport?: typeof fetch
  official?: {
    config: OfficialMemoryConfiguration
    services: OfficialServiceClient
  }
  userRequests?: UserRequests
  secrets?: CloudSecrets
}): ReturnType<typeof createGenerationRunner> {
  const workerId = `project-assistant:${randomUUID()}`
  return (input) =>
    domainResult(async () => {
      if (options.config.model.kind !== 'enabled') fail('unsupported-capability')
      const configuration = options.config.model.configuration
      const inputTokens = Math.min(
        options.config.limits.inputTokens,
        (options.config.limits.modelWindowTokens ?? Number.MAX_SAFE_INTEGER) -
          options.config.limits.outputTokens
      )
      if (inputTokens <= 0) fail('input-too-large')
      const binding = await domainTransaction(options.pool, async (client) => {
        const { record } = await authorizeTurn({ ...input, client, write: true })
        const rows = await client.query<Record<string, unknown>>(
          `SELECT ${conversationColumns} FROM project_assistant.conversations c WHERE c.id=$1`,
          [record.turn.conversationId]
        )
        const { position: _, ...conversation } = PositionedConversationSchema.parse(rows.rows[0])
        const enabled = await client.query<{
          secret_interactions: boolean
          user_interactions: boolean
        }>(
          'SELECT secret_interactions,user_interactions FROM project_assistant.turns WHERE id=$1',
          [input.turnId]
        )
        return {
          conversation: ConversationSchema.parse(conversation),
          piChat: record.piChat,
          roomCli: record.roomCli,
          chat: record.turn.mode.kind === 'chat',
          userInteractions:
            enabled.rows[0]?.user_interactions === true && record.turn.mode.kind === 'chat',
          workspaceAgentChat:
            record.turn.mode.kind === 'chat' &&
            conversation.resourceId === `project-assistant:workspace-agent:${record.projectId}`,
          secretInteractions:
            enabled.rows[0]?.secret_interactions === true &&
            record.turn.mode.kind === 'chat' &&
            conversation.resourceId === `project-assistant:workspace-agent:${record.projectId}`
        }
      })
      const conversation = binding.conversation
      const official = options.official
      if (!official) fail('unsupported-capability')
      let activeClaim: GenerationClaim | undefined
      let secretSession: CloudSecretToolSession | undefined
      let askUserSession: ReturnType<UserRequests['forClaim']> | undefined
      let memoryBinding: TencentBinding | undefined
      const messageImages = new Map<ImageId, { mediaType: ImageMediaType; data: string }>()
      const cacheMessageImages = async (client: PoolClient, messages: readonly Message[]) => {
        const ids = messages.flatMap((message) => message.images?.map((image) => image.id) ?? [])
        for (const [id, data] of await loadConversationMessageImages(
          client,
          conversation.id,
          ids
        )) {
          messageImages.set(id, data)
        }
      }
      const modelOptions = {
        conversation,
        configuration,
        transport: options.transport,
        resolveImage: (id: ImageId) => messageImages.get(id),
        finalRequestGate: {
          inputLimit: inputTokens,
          windowLimit:
            options.config.limits.modelWindowTokens ??
            inputTokens + options.config.limits.outputTokens,
          persist: async (
            snapshot: Parameters<typeof persistFinalRequest>[0]['snapshot'],
            receipt: Parameters<typeof persistFinalRequest>[0]['receipt']
          ) => {
            if (!activeClaim) throw new Error('Generation claim required')
            return persistFinalRequest({
              pool: options.pool,
              claim: activeClaim,
              snapshot,
              receipt
            })
          }
        },
        secretSession: () => secretSession,
        askUserSession: () => askUserSession
      }
      const panelUrl = memoryPanelUrl(official.config)
      const model = createOfficialModelPort({
        ...modelOptions,
        officialConfig: official.config,
        ...(binding.chat
          ? {
              workspaceRepositoryTool: (signal: AbortSignal) => {
                const claim = activeClaim
                if (!claim) throw new Error('Generation claim required')
                return createWorkspaceRepositoryTool(
                  (url) => addClaimedWorkspaceRepository(options.pool, claim, url),
                  signal
                )
              }
            }
          : {}),
        ...(panelUrl && binding.workspaceAgentChat
          ? {
              repositoryTools: (signal: AbortSignal) => {
                if (!memoryBinding || !activeClaim)
                  throw new Error('Repository session unavailable')
                const panel = createCodeGraphPanel({
                  url: panelUrl,
                  config: official.config,
                  ...memoryBinding,
                  signal
                })
                return createCodeGraphTools(
                  codeGraphSession(options.pool, activeClaim, panel),
                  signal
                )
              }
            }
          : {}),
        visibleRecall: (data) =>
          domainTransaction(options.pool, async (client) => {
            const claim = activeClaim
            if (!claim) throw new Error('Generation claim required')
            const { record } = await requireClaim(client, claim)
            return visibleTencentRecall(
              {
                client,
                identity: claim.identity,
                projectId: claim.projectId,
                conversationId: record.turn.conversationId
              },
              data
            )
          }),
        binding: () => memoryBinding
      })
      const assembler = createContextSnapshotPort({
        conversation,
        secretInteractions: binding.secretInteractions && Boolean(options.secrets),
        model: binding.roomCli
          ? {
              async countTokens({ input }) {
                // Local CLIs receive excerpted context. Bound the source snapshot without a provider call.
                return {
                  kind: 'ok',
                  value: {
                    tokens: Buffer.byteLength(JSON.stringify(input)),
                    counterVersion: 'room-cli-utf8-upper-bound-v1'
                  }
                }
              }
            }
          : model,
        readProject: (input) =>
          domainTransaction(options.pool, (client) => requireProject({ ...input, client })),
        readCompletedTurns: (input) =>
          domainTransaction(options.pool, (client) => readCompletedTurns({ ...input, client })),
        readContinuation: (input) =>
          domainTransaction(options.pool, async (client) =>
            (await longConversationEnabled({ ...input, client }))
              ? readConversationContinuation({ ...input, client })
              : null
          ),
        readPlanVersion: (input) =>
          domainTransaction(options.pool, (client) =>
            readPlanVersion({ ...input, projectId: conversation.projectId, client })
          )
      })
      const runner = createGenerationRunner({
        domain: options.domain,
        model: {
          ...model,
          stream: (request) => {
            if (binding.roomCli) {
              if (!activeClaim) fail('attempt-conflict')
              return streamRoomCli(
                options.pool,
                activeClaim,
                binding.roomCli,
                request.snapshot,
                request.signal,
                options.waitForReceipt
              )
            }
            if (!binding.piChat) return model.stream(request)
            if (!activeClaim || !options.config.piChatDirectory) fail('unsupported-capability')
            return streamClaimedPiChat({
              pool: options.pool,
              directory: options.config.piChatDirectory,
              claim: activeClaim,
              model,
              ...request
            })
          }
        },
        workerId,
        leaseMs: options.config.limits.leaseMs,
        prepare: ({ claim, signal }) =>
          domainResult(async () => {
            activeClaim = claim
            askUserSession = binding.userInteractions
              ? options.userRequests?.forClaim(claim)
              : undefined
            if (!binding.roomCli)
              memoryBinding = await ensureTencentBinding({
                pool: options.pool,
                config: official.config,
                services: official.services,
                claim,
                conversationId: conversation.id,
                signal
              })
            secretSession = binding.secretInteractions
              ? options.secrets?.forClaim(claim)
              : undefined
            if (binding.piChat && claim.generation > 1) {
              const original = await domainTransaction(options.pool, async (client) => {
                const { record } = await requireClaim(client, claim)
                const snapshot = record.snapshotId
                  ? await getContextSnapshot({
                      client,
                      identity: claim.identity,
                      input: { snapshotId: record.snapshotId }
                    })
                  : null
                if (snapshot) {
                  await cacheMessageImages(client, [snapshot.currentMessage, ...snapshot.history])
                }
                return snapshot
              })
              if (original) return original
            }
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
                  conversationId: conversation.id,
                  identity: claim.identity,
                  projectId: claim.projectId
                })
                const continuation = (await longConversationEnabled({
                  client,
                  identity: claim.identity,
                  conversationId: conversation.id
                }))
                  ? await readConversationContinuation({
                      client,
                      identity: claim.identity,
                      conversationId: conversation.id,
                      beforeSequence: currentMessage.sequence
                    })
                  : null
                const history =
                  continuation?.history ??
                  (await readCompletedTurns({
                    client,
                    identity: claim.identity,
                    conversationId: conversation.id,
                    contextVersion: context.version,
                    beforeSequence: currentMessage.sequence,
                    limit: 100
                  }))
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
                await cacheMessageImages(client, [currentMessage, ...history])
                return {
                  context,
                  currentMessage,
                  history,
                  ...(continuation
                    ? {
                        continuation: {
                          checkpoint: continuation.checkpoint,
                          hasMore: continuation.hasMore
                        }
                      }
                    : {}),
                  plan,
                  extracted: effects.rows.length > 0
                }
              })
            const initial = await readSource()
            if (!initial.extracted && (binding.roomCli || initial.currentMessage.text.trim().length === 0)) {
              const result = await options.domain.commit({
                claim,
                change: { kind: 'extraction-complete', expectedVersion: initial.context.version }
              })
              if (result.kind === 'error') throw new DomainError(result.error)
            } else if (!initial.extracted)
              await extractTurnContext({
                claim,
                context: initial.context,
                message: initial.currentMessage,
                model,
                domain: options.domain,
                signal
              })
            let source = await readSource()
            const memory: MemoryRecall = { kind: 'degraded', reason: 'unverified', records: [] }
            const assemble = (current: typeof source, assemblySignal: AbortSignal) =>
              assembler.assemble({
                ...current,
                memory,
                identity: claim.identity,
                projectId: claim.projectId,
                attemptId: claim.attemptId,
                model: configuration.model,
                templateVersion: current.continuation
                  ? CONTINUATION_TEMPLATE_VERSION
                  : CONTEXT_TEMPLATE_VERSION,
                budget: {
                  inputTokens,
                  contextTokens: Math.min(options.config.limits.contextTokens, inputTokens),
                  outputTokens: options.config.limits.outputTokens
                },
                signal: assemblySignal
              })
            const restored = await assembleContinuationInput({
              pool: options.pool,
              conversationId: conversation.id,
              source,
              readSource,
              assemble,
              signal
            })
            source = restored.source
            const result = restored.result
            if (result.kind === 'error')
              throw new DomainError(
                result.error.code === 'input-too-large' && source.continuation
                  ? {
                      ...result.error,
                      message:
                        'Earlier conversation context could not be fully restored within the input budget. Please retry after conversation summary processing finishes.',
                      retryable: true
                    }
                  : result.error
              )
            if (source.continuation && result.value.budget.countedInputTokens >= inputTokens * 0.75)
              await options.pool.query(
                `UPDATE project_assistant.conversation_checkpoint_state SET urgent=true,requested=true
                WHERE conversation_id=$1`,
                [conversation.id]
              )
            return result.value
          })
      })
      const result = await runner(input)
      if (result.kind === 'error') throw new DomainError(result.error)
      return result.value
    })
}
