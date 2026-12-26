import { createHash, randomUUID } from 'node:crypto'
import {
  AttemptIdSchema,
  parseRoomCliRequest,
  RoomCliIntentSchema,
  OperationSchemas,
  TurnIdSchema,
  TurnSchema,
  type Identity,
  type OperationInput,
  type ProjectId
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import {
  isLocalDispatchV2Enabled,
  isMultiMemberExecutionEnabled
} from '../backend-runtime-configuration.js'
import { fail, parseCommand } from '../project-domain/domain-error.js'
import {
  lookupOwnedExecutionHost,
  resolveLocalExecutionGrantHost
} from '../project-domain/local-dispatch-guards.js'
import {
  StoredLocalExecutionGrantSchema,
  type StoredLocalExecutionGrant
} from '../project-domain/local-dispatch-proposal.js'
import { revokeTurnLocalDispatches } from '../project-domain/local-dispatch-turn-revocation.js'
import { appendUserMessage } from '../project-domain/messages.js'
import { withOperationReceipt } from '../project-domain/operation-receipts.js'
import { requireConversation } from '../project-domain/project-access.js'
import {
  appendTurnEvent,
  authorizeTurn,
  isActive,
  readGeneration,
  setGenerationState
} from './generation-records.js'
import type { GenerationHooks } from './generation-hooks.js'

export async function assertProjectCanArchive(input: { client: PoolClient; projectId: ProjectId }) {
  const result = await input.client.query(
    'SELECT 1 FROM project_assistant.turns WHERE project_id=$1 AND active AND room_cli IS NULL LIMIT 1',
    [input.projectId]
  )
  if (result.rows.length) fail('active-turn')
}
async function assertConversationIdle(
  client: PoolClient,
  conversationId: string,
  allowPiQueue = false
) {
  if (
    (
      await client.query(
        'SELECT 1 FROM project_assistant.turns WHERE conversation_id=$1 AND active AND (NOT $2 OR NOT pi_chat) LIMIT 1',
        [conversationId, allowPiQueue]
      )
    ).rows.length
  )
    fail('active-turn')
}
export async function submitTurn(
  client: PoolClient,
  identity: Identity,
  raw: OperationInput<'submitTurn'>,
  hooks: GenerationHooks
) {
  const input = parseCommand(OperationSchemas.submitTurn.input, raw)
  if (input.mode.kind !== 'chat' && (!hooks.validatePlanMode || !hooks.completePlan))
    fail('unsupported-capability')
  return withOperationReceipt({
    client,
    subject: identity.subject,
    requestId: input.requestId,
    operation: 'submitTurn',
    payload: input,
    response: TurnSchema,
    authorizeReplay: async (turn) => {
      await authorizeTurn({ client, identity, turnId: turn.id })
    },
    execute: async () => {
      const { project, workspaceAgent } = await requireConversation({
        client,
        identity,
        conversationId: input.conversationId,
        write: true
      })
      if (input.roomCli && input.localExecutionGrant) {
        fail('invalid-input')
      }
      let storedLocalExecutionGrant: StoredLocalExecutionGrant | null = null
      if (input.localExecutionGrant) {
        if (!isLocalDispatchV2Enabled()) fail('unsupported-capability')
        if (input.mode.kind !== 'chat') fail('invalid-input')
        if (
          !(hooks.multiMemberExecutionEnabled ?? isMultiMemberExecutionEnabled()) &&
          project.owner !== identity.subject
        ) {
          fail('forbidden')
        }
        const hostCheck = await resolveLocalExecutionGrantHost(client, {
          projectId: project.id,
          hostId: input.localExecutionGrant.hostId,
          subject: identity.subject
        })
        storedLocalExecutionGrant = StoredLocalExecutionGrantSchema.parse(
          hostCheck.ok
            ? input.localExecutionGrant
            : { ...input.localExecutionGrant, fallbackReason: hostCheck.fallbackReason }
        )
      }
      if (input.roomCli) {
        if (
          !(hooks.multiMemberExecutionEnabled ?? isMultiMemberExecutionEnabled()) &&
          project.owner !== identity.subject
        )
          fail('forbidden')
        const intent = RoomCliIntentSchema.safeParse({
          ...parseRoomCliRequest(input.text),
          hostId: input.roomCli.hostId,
          repositoryId: input.roomCli.repositoryId,
          projectWorkspace: input.roomCli.projectWorkspace,
          temporaryWorkspace: input.roomCli.temporaryWorkspace,
          version: 2
        })
        if (
          input.mode.kind !== 'chat' ||
          input.images?.length ||
          (input.roomCli.projectWorkspace &&
            (input.roomCli.temporaryWorkspace ||
              input.roomCli.repositoryId ||
              !input.roomCli.hostId)) ||
          (input.roomCli.temporaryWorkspace && input.roomCli.repositoryId) ||
          !intent.success ||
          JSON.stringify(intent.data) !== JSON.stringify(input.roomCli)
        )
          fail('invalid-input')
        if (input.roomCli.hostId) {
          const host = await lookupOwnedExecutionHost(client, {
            projectId: project.id,
            hostId: input.roomCli.hostId,
            subject: identity.subject
          })
          if (!host || !host.live) fail('not-found')
          if (host.revoked) fail('host-revoked')
        }
      }
      await hooks.validatePlanMode?.({ client, identity, projectId: project.id, mode: input.mode })
      const piChat = Boolean(hooks.piChatEnabled) && input.mode.kind === 'chat' && !workspaceAgent
      await assertConversationIdle(client, input.conversationId, piChat)
      const turnId = TurnIdSchema.parse(randomUUID()),
        attemptId = AttemptIdSchema.parse(randomUUID())
      const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex')
      await client.query(
        `INSERT INTO project_assistant.turns(id,project_id,conversation_id,requested_by,request_id,input_fingerprint,mode,current_attempt_id,secret_interactions,user_interactions,pi_chat,room_cli,local_execution_grant)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)`,
        [
          turnId,
          project.id,
          input.conversationId,
          identity.subject,
          input.requestId,
          fingerprint,
          JSON.stringify(input.mode),
          attemptId,
          input.secretInteractions === 1 && input.mode.kind === 'chat',
          input.userInteractions === 1 && input.mode.kind === 'chat',
          piChat,
          input.roomCli ?? null,
          storedLocalExecutionGrant ? JSON.stringify(storedLocalExecutionGrant) : null
        ]
      )
      await client.query(
        `INSERT INTO project_assistant.generation_attempts(id,turn_id,room_cli_authorizer,number,state) VALUES($1,$2,$3,1,'{"kind":"queued"}')`,
        [attemptId, turnId, input.roomCli ? identity.subject : null]
      )
      const message = await appendUserMessage({
        client,
        identity,
        conversationId: input.conversationId,
        turnId,
        text: input.text,
        images: input.images
      })
      await client.query('UPDATE project_assistant.turns SET message_id=$2 WHERE id=$1', [
        turnId,
        message.id
      ])
      const record = await readGeneration(client, turnId)
      await appendTurnEvent({ client, record, event: { kind: 'state', state: { kind: 'queued' } } })
      await hooks.recordChange?.({ client, projectId: project.id, kind: 'turn' })
      return record.turn
    }
  })
}
export async function attemptCommand(
  client: PoolClient,
  identity: Identity,
  operation: 'retryTurn' | 'cancelTurn',
  raw: OperationInput<'retryTurn'>,
  hooks: GenerationHooks
) {
  const input = parseCommand(OperationSchemas[operation].input, raw)
  return withOperationReceipt({
    client,
    subject: identity.subject,
    requestId: input.requestId,
    operation,
    payload: input,
    response: TurnSchema,
    authorizeReplay: async () => {
      await authorizeTurn({ client, identity, turnId: input.turnId })
    },
    execute: async () => {
      const { record, project } = await authorizeTurn({
        client,
        identity,
        turnId: input.turnId,
        write: true
      })
      if (
        record.roomCli &&
        (record.turn.requestedBy !== identity.subject ||
          (!(hooks.multiMemberExecutionEnabled ?? isMultiMemberExecutionEnabled()) &&
            project.owner !== identity.subject))
      )
        fail('forbidden')
      if (record.turn.attempt.id !== input.expectedAttemptId) fail('attempt-conflict')
      if (operation === 'cancelTurn') {
        if (isActive(record.turn.attempt.state)) {
          await setGenerationState(client, record, {
            kind: 'cancelled',
            checkpoint: record.checkpoint
          })
          await revokeTurnLocalDispatches(client, {
            projectId: record.projectId,
            turnId: record.turn.id,
            actorSubject: identity.subject
          })
        }
      } else {
        if (isActive(record.turn.attempt.state) || record.turn.attempt.state.kind === 'completed')
          fail('attempt-conflict')
        await assertConversationIdle(client, record.turn.conversationId)
        const id = AttemptIdSchema.parse(randomUUID())
        await client.query(
          `INSERT INTO project_assistant.generation_attempts(id,turn_id,number,room_cli_authorizer,state) VALUES($1,$2,$3,$4,'{"kind":"queued"}')`,
          [
            id,
            input.turnId,
            record.turn.attempt.number + 1,
            record.roomCli ? identity.subject : null
          ]
        )
        await client.query(
          'UPDATE project_assistant.turns SET current_attempt_id=$2,active=true WHERE id=$1',
          [input.turnId, id]
        )
        await revokeTurnLocalDispatches(client, {
          projectId: record.projectId,
          turnId: record.turn.id,
          actorSubject: identity.subject,
          excludeAttemptId: id
        })
        const next = await readGeneration(client, input.turnId)
        await appendTurnEvent({
          client,
          record: next,
          event: { kind: 'state', state: { kind: 'queued' } }
        })
      }
      await hooks.recordChange?.({ client, projectId: record.projectId, kind: 'turn' })
      return (await readGeneration(client, input.turnId)).turn
    }
  })
}
