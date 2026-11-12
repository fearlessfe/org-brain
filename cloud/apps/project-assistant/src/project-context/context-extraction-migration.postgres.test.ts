import { randomUUID } from 'node:crypto'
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
        const turn = ok(
          await domain.submitTurn({
            identity,
            input: {
              conversationId: conversation.id,
              requestId: randomUUID(),
              text: 'Maybe desktop',
              mode: { kind: 'chat' }
            }
          })
        )
        const claim = ok(
          await domain.claim({ identity, turnId: turn.id, workerId: 'migration', leaseMs: 30000 })
        )
        const proposal = ok(
          await domain.commit({
            claim,
            change: {
              kind: 'proposal',
              expectedVersion: 0,
              messageId: turn.messageId,
              patch: [
                {
                  kind: 'add',
                  category: 'constraint',
                  text: 'Desktop',
                  source: { kind: 'message', messageId: turn.messageId }
                }
              ]
            }
          })
        )
        const completion = {
          claim,
          change: { kind: 'extraction-complete' as const, expectedVersion: 0 }
        }
        expect(await domain.commit(completion)).toMatchObject({ kind: 'error' })
        await applyMigrations(database.pool, migrations)
        await applyMigrations(database.pool, migrations)
        expect(ok(await domain.commit(completion)).sequence).toBeGreaterThan(proposal.sequence)
        expect(
          (
            await database.pool.query(
              'SELECT kind FROM project_assistant.generation_effects WHERE turn_id=$1 ORDER BY kind',
              [turn.id]
            )
          ).rows
        ).toEqual([{ kind: 'extraction' }, { kind: 'proposal' }])
        expect(
          (
            await database.pool.query(
              'SELECT status FROM project_assistant.context_proposals WHERE turn_id=$1',
              [turn.id]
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
