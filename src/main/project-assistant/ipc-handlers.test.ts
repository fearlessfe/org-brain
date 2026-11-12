import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { registerProjectAssistantIpc } from './ipc-handlers'
import { createProjectAssistantBridge } from '../../preload/api/project-assistant-bridge'
import { PROJECT_ASSISTANT_IPC } from '../../shared/project-assistant-ipc'
import { ipcTestTransport as transport } from './ipc-test-transport'
import { fixture, json, memoryStore, stored } from './client-test-fixture'

describe('project assistant IPC and preload', () => {
  it('runs domain actions across the validated bridge and denies unknown actions and subframes', async () => {
    let requests = 0
    const { client } = await fixture((_request, response) => {
      requests++
      json(response, { items: [], nextCursor: null })
    }, memoryStore(stored()))
    const ipc = transport()
    const dispose = registerProjectAssistantIpc({
      ipcMain: ipc.main,
      client,
      authorizeSender: (event) => event.sender.id === 91
    })
    const bridge = createProjectAssistantBridge(ipc.preload)
    expect(await bridge.listProjects({})).toEqual({
      kind: 'ok',
      value: { items: [], nextCursor: null }
    })
    expect(await ipc.preload.invoke(PROJECT_ASSISTANT_IPC.invoke, 'constructor', {})).toMatchObject(
      { kind: 'error', error: { code: 'invalid-input' } }
    )
    expect(
      await ipc.preload.invoke(PROJECT_ASSISTANT_IPC.invoke, 'acceptAuthCallback', 'https://evil')
    ).toMatchObject({ kind: 'error', error: { code: 'invalid-input' } })
    const forged = { ...ipc.event, senderFrame: null }
    expect(
      await ipc.handlers.get(PROJECT_ASSISTANT_IPC.invoke)?.(forged, 'listProjects', {})
    ).toMatchObject({ kind: 'error', error: { code: 'unauthenticated' } })
    expect(requests).toBe(1)
    dispose()
    expect(ipc.handlers.size).toBe(0)
  })
  it('reports unsupported when not configured without preventing handler registration', async () => {
    const ipc = transport()
    const dispose = registerProjectAssistantIpc({
      ipcMain: ipc.main,
      client: null,
      authorizeSender: () => true
    })
    const bridge = createProjectAssistantBridge(ipc.preload)
    expect(await bridge.getSession({})).toMatchObject({
      kind: 'error',
      error: { code: 'unsupported-capability' }
    })
    dispose()
  })
  it('does not expose malformed sessions or arbitrary renderer transport fields', async () => {
    let calls = 0
    const bridge = createProjectAssistantBridge({
      async invoke() {
        calls++
        return { kind: 'ok', value: { kind: 'signed-out', accessToken: 'secret' } }
      },
      on() {},
      removeListener() {}
    })
    expect((await bridge.getSession({})).kind).toBe('error')
    expect(
      await bridge.signIn(
        JSON.parse('{"email":"a@test.invalid","password":"x","url":"https://evil"}')
      )
    ).toMatchObject({ kind: 'error', error: { code: 'invalid-input' } })
    expect(calls).toBe(1)
  })
  it('cleans IPC document listeners when the renderer navigates', async () => {
    const { client } = await fixture(
      (_request, response) => json(response, {}),
      memoryStore(stored())
    )
    const ipc = transport()
    const dispose = registerProjectAssistantIpc({
      ipcMain: ipc.main,
      client,
      authorizeSender: () => true
    })
    for (let count = 0; count < 5; count++) {
      await ipc.preload.invoke(PROJECT_ASSISTANT_IPC.subscribeSession)
      expect(ipc.sender.listenerCount('destroyed')).toBe(1)
      ipc.sender.emit('did-start-navigation')
      expect(ipc.sender.listenerCount('destroyed')).toBe(0)
      expect(ipc.sender.listenerCount('did-start-navigation')).toBe(0)
    }
    dispose()
  })
  it('drops a queued domain response after the preload observes sign-out', async () => {
    const emitter = new EventEmitter()
    let reply: ((value: unknown) => void) | undefined
    const response = new Promise<unknown>((resolve) => {
      reply = resolve
    })
    const bridge = createProjectAssistantBridge({
      invoke: async () => response,
      on: (channel, listener) => emitter.on(channel, listener),
      removeListener: (channel, listener) => emitter.removeListener(channel, listener)
    })
    const pending = bridge.listProjects({})
    emitter.emit(PROJECT_ASSISTANT_IPC.session, null, { kind: 'signed-out' })
    reply?.({ kind: 'ok', value: { items: [], nextCursor: null } })
    expect(await pending).toMatchObject({ kind: 'error', error: { code: 'cancelled' } })
  })
})
