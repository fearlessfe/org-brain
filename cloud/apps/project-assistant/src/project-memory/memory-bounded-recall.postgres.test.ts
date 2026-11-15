import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MemoryRecordSchema, type MemoryRecord } from '@orca-cloud/project-assistant-contract'
import { checkpointDatabase } from '../../test-support/checkpoint-database.js'
import {
  contextIdentity as identity,
  contextOk as ok
} from '../../test-support/project-context-database.js'
import { createMemoryRecall } from './memory-recall.js'

const signal = new AbortController().signal

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'bounded candidate memory verification',
  () => {
    let db: Awaited<ReturnType<typeof checkpointDatabase>>
    let record: MemoryRecord
    let messageId: string
    beforeAll(async () => {
      db = await checkpointDatabase()
      const source = await db.send('x'.repeat(2000))
      await db.finish(source)
      messageId = source.message.id
      const bindings = Array.from({ length: 1002 }, (_, index) => {
        const id = randomUUID()
        return {
          id,
          start: index,
          remote: `remote-${index}`,
          record: MemoryRecordSchema.parse({
            recordId: id,
            text: 'x',
            sources: [
              {
                kind: 'discussion',
                subject: identity.subject,
                projectId: source.project.id,
                contextVersion: 0,
                conversationId: source.conversation.id,
                turnId: source.turnId,
                attemptId: source.attemptId,
                messageId: source.message.id,
                author: source.message.author,
                start: index,
                end: index + 1
              }
            ]
          })
        }
      })
      await db.pool.query(
        `INSERT INTO project_assistant.memory_bindings(id,project_id,subject,context_version,discussion_message_id,discussion_attempt_id,discussion_start,record,state,remote_ids)
      SELECT r.id,$1,$2,0,$3,$4,r.start,r.record,CASE WHEN r.start=1001 THEN 'pending' ELSE 'synced' END,
        CASE WHEN r.start=1001 THEN '{}'::text[] ELSE ARRAY[r.remote] END
      FROM jsonb_to_recordset($5::jsonb) AS r(id uuid,start integer,record jsonb,remote text)`,
        [
          source.project.id,
          identity.subject,
          source.message.id,
          source.attemptId,
          JSON.stringify(bindings)
        ]
      )
      const last = bindings[1000]
      if (!last) throw new Error('No binding')
      record = { ...last.record, recordId: last.remote }
    })
    afterAll(async () => {
      await db?.close()
    })
    const query = (read: Parameters<typeof createMemoryRecall>[0]['memory']['read']) =>
      createMemoryRecall({ pool: db.applicationPool, memory: { read } })
        .query({ identity, projectId: db.first.project.id, text: 'x', limit: 20, signal })
        .then(ok)

    it('recalls a verified record after 1000 other bindings while another record is pending', async () => {
      expect(
        await query(async () => ({ kind: 'available', mode: 'semantic', records: [record] }))
      ).toMatchObject({ kind: 'available', records: [record] })
    })
    it('rejects unknown and repeated remote IDs', async () => {
      expect(
        await query(async () => ({
          kind: 'available',
          mode: 'semantic',
          records: [{ ...record, recordId: 'unknown' }]
        }))
      ).toMatchObject({ kind: 'degraded', reason: 'invalid-source', records: [] })
      expect(
        await query(async () => ({
          kind: 'available',
          mode: 'semantic',
          records: [record, record]
        }))
      ).toMatchObject({ kind: 'degraded', reason: 'invalid-source', records: [] })
    })
    it('checks withdrawal after external I/O without using a stale cached source list', async () => {
      expect(
        await query(async () => {
          await db.pool.query(
            'INSERT INTO project_assistant.withdrawn_messages(message_id) VALUES($1)',
            [messageId]
          )
          return { kind: 'available', mode: 'semantic', records: [record] }
        })
      ).toMatchObject({ kind: 'available', records: [] })
    })
  }
)
