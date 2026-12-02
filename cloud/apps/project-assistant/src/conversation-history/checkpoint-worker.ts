import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import {
  ConversationIdSchema,
  IdentitySchema,
  SubjectSchema,
  type Conversation
} from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import { z } from 'zod'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { requireConversation } from '../project-domain/project-access.js'
import { DomainError } from '../project-domain/domain-error.js'
import { fingerprintModelInput } from '../project-context/snapshot-input.js'
import {
  CheckpointSchema,
  checkCheckpointContent,
  checkpointInput,
  CHECKPOINT_TEMPLATE
} from './checkpoint-contract.js'
import {
  longConversationEnabled,
  readCheckpoint,
  readCompletionEvents
} from './conversation-history.js'
import type { CheckpointModel } from './checkpoint-model.js'
import { ConversationSchema } from '@orca-cloud/project-assistant-contract'
import { conversationColumns, PositionedConversationSchema } from '../project-domain/domain-rows.js'

const StateSchema = z.object({
  epoch: z.coerce.number(),
  cursor: z.coerce.number(),
  generation: z.coerce.number()
})
export function createCheckpointWorker(options: {
  pool: Pool
  issuer: string
  model: (conversation: Conversation) => CheckpointModel
  modelName: string
  leaseMs?: number
  inputTokens?: number
}) {
  const workerId = randomUUID()
  const leaseMs = options.leaseMs ?? 120_000
  const runOnce = async (signal: AbortSignal) => {
    const candidate = await options.pool.query<Record<string, unknown>>(
      `SELECT s.conversation_id AS "conversationId",reader.subject
       FROM project_assistant.conversation_checkpoint_state s
       JOIN project_assistant.conversations c ON c.id=s.conversation_id
       JOIN project_assistant.projects p ON p.id=c.project_id AND p.status='active'
       JOIN project_assistant.long_conversation_workspaces w ON w.project_id=p.id AND w.enabled
       JOIN LATERAL (SELECT cp.subject FROM project_assistant.visible_room_members cp
         JOIN project_assistant.project_members pm ON pm.project_id=p.id AND pm.subject=cp.subject AND pm.status='active'
         WHERE cp.conversation_id=c.id AND cp.kind='user' ORDER BY (pm.role='owner') DESC,cp.subject LIMIT 1) reader ON true
       WHERE s.requested AND s.next_attempt_at<=clock_timestamp()
       AND (s.lease_until IS NULL OR s.lease_until<=clock_timestamp())
       AND (s.urgent OR (SELECT count(*) FROM (SELECT 1 FROM project_assistant.conversation_completion_events e
         WHERE e.conversation_id=s.conversation_id AND e.valid AND e.id>s.cursor LIMIT 13) pending)>=13)
       ORDER BY s.next_attempt_at,s.conversation_id LIMIT 1`
    )
    if (!candidate.rows[0] || signal.aborted) return false
    const selected = z
      .object({ conversationId: ConversationIdSchema, subject: SubjectSchema })
      .parse(candidate.rows[0])
    const identity = IdentitySchema.parse({
      kind: 'project-assistant-user',
      issuer: options.issuer,
      subject: selected.subject
    })
    const claimed = await domainTransaction(options.pool, async (client) => {
      const access = { ...selected, client, identity }
      if (!(await longConversationEnabled(access))) return null
      await requireConversation(access)
      const row = await client.query<Record<string, unknown>>(
        `UPDATE project_assistant.conversation_checkpoint_state SET worker_id=$2,generation=generation+1,
         lease_until=clock_timestamp()+$3::int*interval '1 millisecond'
         WHERE conversation_id=$1 AND requested AND next_attempt_at<=clock_timestamp()
         AND (lease_until IS NULL OR lease_until<=clock_timestamp()) RETURNING epoch,cursor,generation`,
        [selected.conversationId, workerId, leaseMs]
      )
      if (!row.rows[0]) return null
      const state = StateSchema.parse(row.rows[0])
      const previous = await readCheckpoint(access)
      const events = await readCompletionEvents({ ...access, after: state.cursor, limit: 16 })
      const thread = await client.query<Record<string, unknown>>(
        `SELECT ${conversationColumns} FROM project_assistant.conversations c WHERE c.id=$1`,
        [selected.conversationId]
      )
      const { position: _, ...conversation } = PositionedConversationSchema.parse(thread.rows[0])
      return { ...state, previous, events, conversation: ConversationSchema.parse(conversation) }
    }).catch((error: unknown) => {
      if (
        error instanceof DomainError &&
        ['not-found', 'project-archived'].includes(error.detail.code)
      )
        return null
      throw error
    })
    if (!claimed) return false
    try {
      const signalWithDeadline = AbortSignal.any([
        signal,
        AbortSignal.timeout(Math.max(1, leaseMs - 100))
      ])
      const model = options.model(claimed.conversation)
      let events = claimed.events
      let input = checkpointInput({ previous: claimed.previous, events, model: options.modelName })
      while (events.length) {
        signalWithDeadline.throwIfAborted()
        const counted = await model.countTokens({ input, signal: signalWithDeadline })
        if (counted.kind === 'error') throw new Error(counted.error.code)
        if (counted.value.tokens <= (options.inputTokens ?? 16_000)) break
        events = events.slice(0, Math.floor(events.length / 2))
        input = checkpointInput({ previous: claimed.previous, events, model: options.modelName })
      }
      if (!events.length) throw new Error('Checkpoint batch cannot fit input budget')
      const response = await model.summarize({ input, signal: signalWithDeadline })
      signalWithDeadline.throwIfAborted()
      const content = checkCheckpointContent(response, claimed.previous?.content ?? null, events)
      const last = events.at(-1)
      if (!last) return false
      return await domainTransaction(options.pool, async (client) => {
        const access = { ...selected, identity, client }
        if (!(await longConversationEnabled(access))) return false
        const locked = await client.query(
          `SELECT 1 FROM project_assistant.conversation_checkpoint_state WHERE conversation_id=$1 AND epoch=$2
           AND cursor=$3 AND worker_id=$4 AND generation=$5 AND lease_until>clock_timestamp() FOR UPDATE`,
          [selected.conversationId, claimed.epoch, claimed.cursor, workerId, claimed.generation]
        )
        if (locked.rows.length !== 1 || signalWithDeadline.aborted) return false
        const checkpoint = CheckpointSchema.parse({
          kind: 'conversation-checkpoint',
          version: 1,
          id: randomUUID(),
          conversationId: selected.conversationId,
          revision: (claimed.previous?.revision ?? 0) + 1,
          epoch: claimed.epoch,
          cursor: last.id,
          coveredTurns: (claimed.previous?.coveredTurns ?? 0) + events.length,
          throughSequence: Math.max(
            claimed.previous?.throughSequence ?? 0,
            ...events.flatMap((event) => event.messages.map((m) => m.sequence))
          ),
          content
        })
        await client.query(
          `INSERT INTO project_assistant.conversation_checkpoints(id,conversation_id,epoch,cursor,parent_id,payload,input_fingerprint,model,template_version)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            checkpoint.id,
            selected.conversationId,
            claimed.epoch,
            last.id,
            claimed.previous?.id ?? null,
            JSON.stringify(checkpoint),
            fingerprintModelInput(input),
            options.modelName,
            CHECKPOINT_TEMPLATE
          ]
        )
        await client.query(
          `INSERT INTO project_assistant.conversation_checkpoint_sources(checkpoint_id,event_id)
          SELECT $1,unnest($2::bigint[])`,
          [checkpoint.id, events.map((event) => event.id)]
        )
        await client.query(
          `UPDATE project_assistant.conversation_checkpoint_state SET cursor=$2,checkpoint_id=$3,worker_id=NULL,lease_until=NULL,
           requested=EXISTS(SELECT 1 FROM project_assistant.conversation_completion_events WHERE conversation_id=$1 AND valid AND id>$2),
           consecutive_failures=0,urgent=false,next_attempt_at=clock_timestamp() WHERE conversation_id=$1`,
          [selected.conversationId, last.id, checkpoint.id]
        )
        return true
      })
    } catch {
      await options.pool.query(
        `UPDATE project_assistant.conversation_checkpoint_state
        SET worker_id=NULL,lease_until=NULL,
        requested=consecutive_failures<4,consecutive_failures=(consecutive_failures+1)%5,
        next_attempt_at=clock_timestamp()+interval '10 seconds'*(consecutive_failures+1)
        WHERE conversation_id=$1 AND worker_id=$2 AND generation=$3`,
        [selected.conversationId, workerId, claimed.generation]
      )
      return false
    }
  }
  return {
    runOnce,
    async run(signal: AbortSignal) {
      while (!signal.aborted) {
        await runOnce(signal)
        await delay(500, undefined, { signal }).catch((error: unknown) => {
          if (!signal.aborted) throw error
        })
      }
    }
  }
}
