import { randomUUID } from 'node:crypto'
import {
  createContextDatabase,
  contextIdentity as identity,
  contextOk as ok
} from './project-context-database.js'
import { createGenerationDomain } from '../src/generation/generation-domain.js'
import {
  assertSnapshotSources,
  persistContextSnapshot
} from '../src/project-context/context-snapshot-store.js'
import { domainTransaction } from '../src/postgres/domain-transaction.js'
import { readConversationContinuation } from '../src/conversation-history/conversation-history.js'
import { messageColumns, MessageRowsSchema } from '../src/project-domain/domain-rows.js'

export async function checkpointDatabase() {
  const db = await createContextDatabase()
  const first = await db.turn()
  const generation = createGenerationDomain({
    pool: db.applicationPool,
    hooks: {
      assertSnapshotSources: ({ client, claim, snapshotId }) =>
        assertSnapshotSources({ client, identity: claim.identity, snapshotId }),
      persistSnapshot: async ({ client, claim, snapshot }) => {
        await persistContextSnapshot({ client, identity: claim.identity, snapshot })
      }
    }
  })
  await db.pool.query('UPDATE project_assistant.turns SET active=false WHERE id=$1', [first.turnId])
  await db.pool.query(
    'INSERT INTO project_assistant.long_conversation_workspaces(project_id,enabled) VALUES($1,true)',
    [first.project.id]
  )
  const send = async (text: string) => {
    const turn = ok(
      await generation.submitTurn({
        identity,
        input: {
          conversationId: first.conversation.id,
          requestId: randomUUID(),
          text,
          mode: { kind: 'chat' }
        }
      })
    )
    const message = MessageRowsSchema.parse(
      (
        await db.pool.query(
          `SELECT ${messageColumns} FROM project_assistant.messages m
      JOIN project_assistant.conversation_participants cp ON cp.id=m.participant_id WHERE m.id=$1`,
          [turn.messageId]
        )
      ).rows
    )[0]
    if (!message) throw new Error('Missing message')
    return { ...first, message, turnId: turn.id, attemptId: turn.attempt.id }
  }
  const finish = async (turn: Awaited<ReturnType<typeof send>>, answer = 'Completed step') => {
    const claim = ok(
      await generation.claim({
        identity,
        turnId: turn.turnId,
        workerId: 'checkpoint-test',
        leaseMs: 300_000
      })
    )
    const snapshot = await db.snapshot(turn)
    ok(await generation.commit({ claim, change: { kind: 'snapshot', snapshot } }))
    ok(
      await generation.commit({
        claim,
        change: {
          kind: 'checkpoint',
          event: {
            kind: 'checkpoint',
            text: answer,
            state: { kind: 'streaming', snapshotId: snapshot.id, checkpoint: 0 }
          }
        }
      })
    )
    ok(
      await generation.commit({
        claim,
        change: {
          kind: 'complete',
          text: answer,
          plan: null,
          usage: { inputTokens: 10, outputTokens: 10 }
        }
      })
    )
  }
  const continuation = (beforeSequence = Number.MAX_SAFE_INTEGER) =>
    domainTransaction(db.applicationPool, (client) =>
      readConversationContinuation({
        client,
        identity,
        conversationId: first.conversation.id,
        beforeSequence
      })
    )
  return { ...db, first, generation, send, finish, continuation }
}
