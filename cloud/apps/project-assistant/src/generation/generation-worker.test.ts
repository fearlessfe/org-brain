import { expect, it, vi } from 'vitest'
import { createGenerationWorker } from './generation-worker.js'

it('allows another subject to run while one waits and aborts in-flight work on shutdown', async () => {
  const pool = {
    query: vi.fn(async () => ({
      command: 'SELECT',
      rowCount: 2,
      oid: 0,
      fields: [],
      rows: [
        {
          roomCli: false,
          turnId: '10000000-0000-4000-8000-000000000001',
          subject: '20000000-0000-4000-8000-000000000001'
        },
        {
          roomCli: false,
          turnId: '10000000-0000-4000-8000-000000000002',
          subject: '20000000-0000-4000-8000-000000000002'
        }
      ]
    }))
  }
  const controller = new AbortController(),
    started: string[] = [],
    aborted: string[] = []
  const domain = { recoverExpired: async () => ({ kind: 'ok', value: { recovered: 0 } }) as const }
  const run = createGenerationWorker({
    pool,
    domain,
    issuer: 'https://auth.test',
    pollMs: 100,
    concurrency: 2,
    run: async (input) => {
      started.push(input.identity.subject)
      await new Promise<void>((resolve) =>
        input.signal.addEventListener(
          'abort',
          () => {
            aborted.push(input.identity.subject)
            resolve()
          },
          { once: true }
        )
      )
      return { kind: 'ok', value: { turnId: input.turnId } }
    }
  })(controller.signal)
  await vi.waitFor(() => expect(started).toHaveLength(2))
  await new Promise((resolve) => setTimeout(resolve, 140))
  expect(started).toHaveLength(2)
  controller.abort()
  await run
  expect(aborted).toEqual(started)
})

it('aborts other pending turns when a worker fails instead of waiting for human input', async () => {
  const pool = {
    query: async () => ({
      rows: [
        {
          roomCli: false,
          turnId: '10000000-0000-4000-8000-000000000001',
          subject: '20000000-0000-4000-8000-000000000001'
        },
        {
          roomCli: false,
          turnId: '10000000-0000-4000-8000-000000000002',
          subject: '20000000-0000-4000-8000-000000000002'
        }
      ]
    })
  }
  const started: string[] = []
  let release: () => void = () => {}
  const failure = new Promise<void>((resolve) => {
    release = resolve
  })
  let cancelled = false
  const running = createGenerationWorker({
    pool,
    domain: { recoverExpired: async () => ({ kind: 'ok', value: { recovered: 0 } }) as const },
    issuer: 'https://auth.test',
    pollMs: 100,
    concurrency: 2,
    run: async (input) => {
      started.push(input.identity.subject)
      if (input.identity.subject.endsWith('1')) {
        await failure
        throw new Error('Synthetic worker failure')
      }
      await new Promise<void>((resolve) =>
        input.signal.addEventListener(
          'abort',
          () => {
            cancelled = true
            resolve()
          },
          { once: true }
        )
      )
      return { kind: 'ok', value: { turnId: input.turnId } }
    }
  })(new AbortController().signal)
  const rejected = expect(running).rejects.toThrow('Generation worker unavailable')
  await vi.waitFor(() => expect(started).toHaveLength(2))
  release()
  await rejected
  expect(cancelled).toBe(true)
})
