import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkpointDatabase } from '../../test-support/checkpoint-database.js'
import {
  contextIdentity as identity,
  contextOk as ok
} from '../../test-support/project-context-database.js'
import { createBackendGeneration } from '../backend-generation.js'
import { loadConfig } from '../config.js'
import {
  configuration,
  extractionResponse
} from '../conversation-agent/model-fixture.test-support.js'
import { officialConfig } from '../official-memory/official-fixture.test-support.js'
import { createOfficialMemoryHttpFixture } from '../../test-support/official-memory-http-fixture.js'
import { createOfficialServiceClient } from '../official-memory/service-client.js'
import { fixtureEnvironment } from '../../test-support/backend-http-fixture.js'

const signal = new AbortController().signal

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'bounded continuation wait and cancellation',
  () => {
    let db: Awaited<ReturnType<typeof checkpointDatabase>>
    let memory: Awaited<ReturnType<typeof createOfficialMemoryHttpFixture>>
    beforeEach(async () => {
      memory = await createOfficialMemoryHttpFixture()
      db = await checkpointDatabase()
      await db.finish(await db.send('Large old requirement '.repeat(300)))
    })
    afterEach(async () => {
      await db?.close()
      await memory?.close()
    })
    function runner(onLarge: () => void) {
      const config = loadConfig({
        ...fixtureEnvironment(db.runtimeUrl, 'proof-secret-proof-secret-proof-secret')
      }).backend
      if (config.kind !== 'enabled') throw new Error('No config')
      return createBackendGeneration({
        waitForReceipt: async () => {
          throw new Error('Unexpected CLI stage')
        },
        pool: db.applicationPool,
        domain: db.generation,
        config: {
          ...config,
          officialMemory: officialConfig,
          model: { kind: 'enabled', configuration }
        },
        official: {
          config: officialConfig,
          services: createOfficialServiceClient({ ...officialConfig, coreUrl: memory.url })
        },
        transport: async (url, init) => {
          if (String(url).endsWith('/count_tokens')) {
            const text = String(init?.body)
            const large = text.includes('Large old requirement')
            if (large) onLarge()
            return Response.json({ input_tokens: large ? 50000 : 100 })
          }
          return extractionResponse({ kind: 'none', mode: { kind: 'chat' } })
        }
      })
    }
    it('times out once without saving a snapshot or silently deleting uncovered context', async () => {
      const turn = await db.send('Continue')
      const started = Date.now()
      const result = await runner(() => {})({ identity, turnId: turn.turnId, signal })
      expect(result).toMatchObject({
        kind: 'error',
        error: { code: 'input-too-large', retryable: true }
      })
      expect(Date.now() - started).toBeLessThan(8000)
      expect(
        (
          await db.pool.query(
            'SELECT 1 FROM project_assistant.context_snapshots WHERE attempt_id=$1',
            [turn.attemptId]
          )
        ).rows
      ).toHaveLength(0)
    }, 10000)
    it('stops pending restoration after a user cancellation and never starts a late answer', async () => {
      const turn = await db.send('Continue')
      let entered = () => {}
      const large = new Promise<void>((resolve) => {
        entered = resolve
      })
      const running = runner(entered)({ identity, turnId: turn.turnId, signal })
      await large
      ok(
        await db.generation.cancelTurn({
          identity,
          input: {
            turnId: turn.turnId,
            expectedAttemptId: turn.attemptId,
            requestId: crypto.randomUUID()
          }
        })
      )
      expect(await running).toMatchObject({ kind: 'error', error: { code: 'cancelled' } })
      expect(
        (
          await db.pool.query(
            'SELECT 1 FROM project_assistant.context_snapshots WHERE attempt_id=$1',
            [turn.attemptId]
          )
        ).rows
      ).toHaveLength(0)
    }, 10000)
  }
)
