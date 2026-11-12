import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TurnEventSchema,
  type ProjectChange,
  type Result,
  type TurnEvent
} from '@orca-cloud/project-assistant-contract'
import { createProjectAssistantBridge } from '../../preload/api/project-assistant-bridge'
import { PROJECT_ASSISTANT_IPC as channels } from '../../shared/project-assistant-ipc'
import { registerProjectAssistantIpc } from './ipc-handlers'
import { ipcTestTransport } from './ipc-test-transport'
import { fixture, json, memoryStore, stored, TURN_ID, ATTEMPT_ID } from './client-test-fixture'
import { PROJECT_ID, realtimeFixture } from './realtime-test-server'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})
function desktop(client: Parameters<typeof registerProjectAssistantIpc>[0]['client']) {
  const ipc = ipcTestTransport()
  cleanups.push(
    registerProjectAssistantIpc({ ipcMain: ipc.main, client, authorizeSender: () => true })
  )
  return { ...ipc, bridge: createProjectAssistantBridge(ipc.preload) }
}

describe('desktop project assistant subscriptions', () => {
  it('delivers private project replay and live hints through main IPC and preload', async () => {
    let sequence = 1
    const f = await realtimeFixture({
      read: (after, response) =>
        json(response, {
          items: Array.from({ length: sequence - after }, (_, index) => ({
            projectId: PROJECT_ID,
            sequence: after + index + 1,
            kind: 'context'
          })),
          hasMore: false
        })
    })
    cleanups.push(f.close)
    const ipc = desktop(f.client)
    const seen: Result<ProjectChange>[] = []
    const subscription = await ipc.bridge.watchProject(
      { projectId: PROJECT_ID, after: 0 },
      (value) => seen.push(value)
    )
    expect(subscription.kind).toBe('ok')
    expect(seen).toEqual([
      { kind: 'ok', value: { projectId: PROJECT_ID, sequence: 1, kind: 'context' } }
    ])
    sequence = 2
    f.hint(2)
    await expect.poll(() => seen.length).toBe(2)
    expect(seen[1]).toEqual({
      kind: 'ok',
      value: { projectId: PROJECT_ID, sequence: 2, kind: 'context' }
    })
    if (subscription.kind === 'ok') {
      subscription.value.unsubscribe()
    }
    expect(ipc.emitter.listenerCount(channels.event)).toBe(0)
    sequence = 3
    f.hint(3)
    expect(seen).toHaveLength(2)
  })

  it.each(['completed', 'cancelled', 'failed', 'interrupted', 'error'] as const)(
    'removes the preload listener automatically after %s, including before subscription acknowledgement',
    async (kind) => {
      const { client } = await fixture(
        (_request, response) => json(response, {}),
        memoryStore(stored())
      )
      const stop = vi.fn()
      const error = {
        code: 'service-unavailable',
        message: 'Disconnected',
        retryable: true
      } as const
      const state =
        kind === 'completed'
          ? { kind, messageId: PROJECT_ID }
          : kind === 'failed'
            ? { kind, error }
            : kind === 'interrupted'
              ? { kind, checkpoint: 1, reason: 'provider-disconnected' as const }
              : { kind: 'cancelled' as const, checkpoint: 1 }
      const event: Result<TurnEvent> =
        kind === 'error'
          ? { kind, error }
          : {
              kind: 'ok',
              value: TurnEventSchema.parse({
                contractVersion: 1,
                turnId: TURN_ID,
                attemptId: ATTEMPT_ID,
                sequence: 1,
                event: { kind: 'state', state }
              })
            }
      vi.spyOn(client.bridge, 'watchTurn').mockImplementation(async (_input, listener) => {
        listener(event)
        return { kind: 'ok', value: { unsubscribe: stop } }
      })
      const ipc = desktop(client)
      const listener = vi.fn()
      const result = await ipc.bridge.watchTurn({ turnId: TURN_ID }, listener)
      expect(result.kind).toBe('ok')
      expect(listener).toHaveBeenCalledExactlyOnceWith(event)
      expect(ipc.emitter.listenerCount(channels.event)).toBe(0)
      expect(stop).toHaveBeenCalledOnce()
      if (result.kind === 'ok') {
        result.value.unsubscribe()
      }
      expect(stop).toHaveBeenCalledOnce()
    }
  )

  it('cleans a terminal turn received after acknowledgement without affecting project subscriptions', async () => {
    const { client } = await fixture(
      (_request, response) => json(response, {}),
      memoryStore(stored())
    )
    let receive: ((value: Result<TurnEvent>) => void) | undefined
    const stopTurn = vi.fn(),
      stopProject = vi.fn()
    vi.spyOn(client.bridge, 'watchTurn').mockImplementation(async (_input, listener) => {
      receive = listener
      return { kind: 'ok', value: { unsubscribe: stopTurn } }
    })
    vi.spyOn(client.bridge, 'watchProject').mockResolvedValue({
      kind: 'ok',
      value: { unsubscribe: stopProject }
    })
    const ipc = desktop(client)
    await ipc.bridge.watchProject({ projectId: PROJECT_ID, after: 0 }, () => {})
    await ipc.bridge.watchTurn({ turnId: TURN_ID }, () => {})
    expect(ipc.emitter.listenerCount(channels.event)).toBe(2)
    receive?.({
      kind: 'ok',
      value: TurnEventSchema.parse({
        contractVersion: 1,
        turnId: TURN_ID,
        attemptId: ATTEMPT_ID,
        sequence: 1,
        event: { kind: 'state', state: { kind: 'cancelled', checkpoint: 0 } }
      })
    })
    expect(ipc.emitter.listenerCount(channels.event)).toBe(1)
    expect(stopTurn).toHaveBeenCalledOnce()
    expect(stopProject).not.toHaveBeenCalled()
    await ipc.bridge.signOut({})
    expect(ipc.emitter.listenerCount(channels.event)).toBe(0)
    expect(stopProject).toHaveBeenCalledOnce()
  })

  it('enforces project subscription ownership, sender trust and navigation cleanup', async () => {
    const { client } = await fixture(
      (_request, response) => json(response, {}),
      memoryStore(stored())
    )
    const stop = vi.fn()
    const watch = vi
      .spyOn(client.bridge, 'watchProject')
      .mockResolvedValue({ kind: 'ok', value: { unsubscribe: stop } })
    const ipc = desktop(client)
    const id = crypto.randomUUID()
    const request = { subscriptionId: id, input: { projectId: PROJECT_ID, after: 0 } }
    expect(
      await ipc.handlers.get(channels.watchProject)?.({ ...ipc.event, senderFrame: null }, request)
    ).toMatchObject({ kind: 'error' })
    expect(watch).not.toHaveBeenCalled()
    expect(await ipc.preload.invoke(channels.watchProject, request)).toMatchObject({ kind: 'ok' })
    const other = ipcTestTransport()
    other.sender.id = 92
    await ipc.handlers.get(channels.unwatch)?.(other.event, id)
    expect(stop).not.toHaveBeenCalled()
    ipc.sender.emit('did-start-navigation')
    expect(stop).toHaveBeenCalledOnce()
  })
})
