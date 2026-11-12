import { EventEmitter } from 'node:events'
import type { IpcMainInvokeEvent } from 'electron'

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
export function ipcTestTransport() {
  const handlers = new Map<string, Handler>()
  const emitter = new EventEmitter()
  const sender = Object.assign(new EventEmitter(), {
    id: 91,
    mainFrame: {},
    isDestroyed: () => false,
    send(channel: string, value: unknown) {
      emitter.emit(channel, null, value)
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The tested IPC adapter uses only sender, senderFrame and the sender members defined by this fixture.
  const event = { sender, senderFrame: sender.mainFrame } as unknown as IpcMainInvokeEvent
  return {
    handlers,
    emitter,
    sender,
    event,
    main: {
      handle(channel: string, handler: Handler) {
        handlers.set(channel, handler)
      },
      removeHandler(channel: string) {
        handlers.delete(channel)
      }
    },
    preload: {
      async invoke(channel: string, ...args: unknown[]) {
        return handlers.get(channel)?.(event, ...args)
      },
      on(channel: string, listener: (event: unknown, raw: unknown) => void) {
        emitter.on(channel, listener)
      },
      removeListener(channel: string, listener: (event: unknown, raw: unknown) => void) {
        emitter.removeListener(channel, listener)
      }
    }
  }
}
