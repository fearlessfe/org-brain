import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { AttemptIdSchema, SnapshotIdSchema } from '@orca-cloud/project-assistant-contract'
import type { ModelPort, ModelStreamEvent } from '../ports/model.js'
import { snapshot } from './model-fixture.test-support.js'
import { streamPiRoom } from './pi-room.js'

describe('Pi room submission recovery', () => {
  it('reopens a settled SQLite submission and replays its parts, while a new attempt generates again', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'orca-durable-room-'))
    const original = snapshot()
    const usage = { inputTokens: 20, outputTokens: 7 }
    let calls = 0
    let storeId: string | undefined
    const bindStore = async (id: string) => {
      storeId ??= id
      if (storeId !== id) throw new Error('Pi room storage changed')
    }
    const stream: ModelPort['stream'] = async function* ({ snapshot: input }) {
      calls++
      yield { kind: 'activity', activity: { kind: 'reasoning', id: 'r1', text: 'Reading' } }
      yield { kind: 'delta', text: input.currentMessage.text }
      yield { kind: 'finished', reason: 'complete', usage }
    }
    const run = async (input = original, volume = directory) => {
      const events: ModelStreamEvent[] = []
      for await (const event of streamPiRoom({
        directory: volume,
        bindStore,
        snapshot: input,
        stream,
        signal: new AbortController().signal
      })) {
        events.push(event)
        if (event.kind === 'finished') break
      }
      return events
    }
    try {
      const expected = [
        { kind: 'activity', activity: { kind: 'reasoning', id: 'r1', text: 'Reading' } },
        { kind: 'delta', text: '新背景' },
        { kind: 'finished', reason: 'complete', usage }
      ]
      expect(await run()).toEqual(expected)
      expect(await run()).toEqual(expected)
      await expect(run(original, join(directory, 'empty'))).rejects.toThrow(
        'Pi room storage changed'
      )
      expect(calls).toBe(1)
      await expect(run({ ...original, id: SnapshotIdSchema.parse(randomUUID()) })).rejects.toThrow(
        'snapshot changed'
      )
      expect(
        await run({
          ...original,
          id: SnapshotIdSchema.parse(randomUUID()),
          attemptId: AttemptIdSchema.parse(randomUUID())
        })
      ).toEqual(expected)
      expect(calls).toBe(2)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
