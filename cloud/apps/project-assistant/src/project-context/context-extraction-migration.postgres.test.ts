import { randomUUID } from 'node:crypto'
import { AttemptIdSchema, TurnIdSchema } from '@orca-cloud/project-assistant-contract'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { describe, expect, it } from 'vitest'
import { createTestDatabase } from '../../test-support/project-database.js'
import { identity, ok } from '../../test-support/generation-database.js'
import { applyMigrations } from '../postgres/apply-migrations.js'
import { migrations } from '../postgres/migrations.js'
import { createProjectDomain } from '../project-domain/project-domain.js'
import { createGenerationDomain } from '../generation/generation-domain.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'P08 none completion migration',
  () => {
    it('upgrades registry seven without losing an existing proposal or effect and reapplies safely', async () => {
      const database = await createTestDatabase()
      try {
        await applyMigrations(database.pool, migrations.slice(0, 7))
        await database.grantRuntime()
        const projects = createProjectDomain({
          pool: database.applicationPool,
          assertProjectCanArchive: async () => {}
        })
        const project = ok(
          await projects.createProject({
            identity,
            input: { requestId: randomUUID(), name: 'Before eight' }
          })
        )
        const conversation = ok(
          await projects.createConversation({
            identity,
            input: { projectId: project.id, requestId: randomUUID(), title: 'Migration' }
          })
        )
        const domain = createGenerationDomain({ pool: database.applicationPool })
        const turnId = TurnIdSchema.parse(randomUUID())
        const attemptId = AttemptIdSchema.parse(randomUUID())
        // Seed the historical schema rather than running today's submit command against registry seven.
        await domainTransaction(database.applicationPool, async (client) => {
          await client.query(
            `INSERT INTO project_assistant.turns(id,project_id,conversation_id,requested_by,request_id,input_fingerprint,mode,current_attempt_id)
            VALUES($1,$2,$3,$4,$5,$6,'{"kind":"chat"}',$7)`,
            [
              turnId,
              project.id,
              conversation.id,
              identity.subject,
              randomUUID(),
              'a'.repeat(64),
              attemptId
            ]
          )
          await client.query(
            `INSERT INTO project_assistant.generation_attempts(id,turn_id,number,state) VALUES($1,$2,1,'{"kind":"queued"}')`,
            [attemptId, turnId]
          )
          const messageId = randomUUID()
          await client.query(
            `INSERT INTO project_assistant.messages(id,conversation_id,turn_id,participant_id,text,sequence)
            SELECT $1,$2,$3,id,'Maybe desktop',1 FROM project_assistant.conversation_participants
            WHERE conversation_id=$2 AND subject=$4`,
            [messageId, conversation.id, turnId, identity.subject]
          )
          await client.query(
            'UPDATE project_assistant.turns SET message_id=$2,next_event_sequence=2 WHERE id=$1',
            [turnId, messageId]
          )
          const patch = [
            {
              kind: 'add',
              category: 'constraint',
              text: 'Desktop',
              source: { kind: 'message', messageId }
            }
          ]
          await client.query(
            `INSERT INTO project_assistant.context_proposals(id,project_id,turn_id,message_id,base_version,patch,status)
             VALUES ($1,$2,$3,$4,0,$5,'pending')`,
            [randomUUID(), project.id, turnId, messageId, JSON.stringify(patch)]
          )
          await client.query(
            `INSERT INTO project_assistant.turn_events(turn_id,attempt_id,sequence,event)
             VALUES ($1,$2,1,'{"kind":"state","state":{"kind":"queued"}}')`,
            [turnId, attemptId]
          )
          await client.query(
            `INSERT INTO project_assistant.generation_effects(turn_id,kind,fingerprint,context_version,event_sequence)
             VALUES ($1,'proposal',$2,0,1)`,
            [turnId, 'a'.repeat(64)]
          )
        })
        await expect(
          database.pool.query(
            `INSERT INTO project_assistant.generation_effects(turn_id,kind,fingerprint,context_version,event_sequence)
           VALUES ($1,'extraction',$2,0,1)`,
            [turnId, 'b'.repeat(64)]
          )
        ).rejects.toMatchObject({ code: '23514' })
        await applyMigrations(database.pool, migrations)
        await database.grantRuntime()
        await applyMigrations(database.pool, migrations)
        const claim = ok(
          await domain.claim({ identity, turnId, workerId: 'migration', leaseMs: 30000 })
        )
        const completion = {
          claim,
          change: { kind: 'extraction-complete' as const, expectedVersion: 0 }
        }
        expect(ok(await domain.commit(completion)).sequence).toBeGreaterThan(1)
        expect(
          (
            await database.pool.query(
              'SELECT kind FROM project_assistant.generation_effects WHERE turn_id=$1 ORDER BY kind',
              [turnId]
            )
          ).rows
        ).toEqual([{ kind: 'extraction' }, { kind: 'proposal' }])
        expect(
          (
            await database.pool.query(
              'SELECT status FROM project_assistant.context_proposals WHERE turn_id=$1',
              [turnId]
            )
          ).rows
        ).toEqual([{ status: 'pending' }])
        expect(
          (
            await database.pool.query(
              'SELECT version FROM project_assistant.context_versions WHERE project_id=$1',
              [project.id]
            )
          ).rows.map((row) => Number(row.version))
        ).toEqual([0])
      } finally {
        await database.close()
      }
    })
  }
)
