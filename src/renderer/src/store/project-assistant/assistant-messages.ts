import { listRoomMessages } from '../../../../shared/project-assistant-room-turn'
import {
  supportsRoomChatQueue,
  type OperationOutput,
  type Message
} from '@orca-cloud/project-assistant-contract'
import type { AssistantRuntime } from './assistant-runtime'

type MessagePage = OperationOutput<'listMessages'>
const latestMessageLimit = 20
const historyPageLimit = 100

export function loadRoomChatCapabilities(
  runtime: AssistantRuntime,
  refreshMessages: () => Promise<void>
) {
  return runtime.read(
    'capabilities',
    () => runtime.bridge.getCapabilities({}),
    (capabilities) => {
      const previous = runtime.get().capabilities
      runtime.set({ capabilities })
      if (
        capabilities.kind === 'ready' &&
        supportsRoomChatQueue(capabilities.value) &&
        !(previous?.kind === 'ready' && supportsRoomChatQueue(previous.value)) &&
        runtime.get().conversationId
      ) {
        void refreshMessages()
      }
    },
    'session'
  )
}

export function createMessageReader(runtime: AssistantRuntime, onLoaded: () => void) {
  const { bridge, get, set } = runtime
  let flight: {
    valid: () => boolean
    promise: Promise<void>
    more: boolean
    refresh: boolean
  } | null = null
  const readPage = async (more: boolean) => {
    const conversationId = get().conversationId
    if (!conversationId) {
      return
    }
    const previous = get().messages
    const page = previous.kind === 'ready' ? previous.value : null
    if (more && !page?.nextCursor) {
      return
    }
    let history = get().messageHistory
    await runtime.read(
      'messages',
      async () => {
        const input = {
          conversationId,
          cursor: more ? (page?.nextCursor ?? undefined) : undefined
        }
        const capabilities = get().capabilities
        let result = await listRoomMessages(bridge, {
          ...(capabilities?.kind === 'ready' &&
            supportsRoomChatQueue(capabilities.value) && { includeActiveTurn: true }),
          ...input,
          limit: more || history === 'legacy' ? historyPageLimit : latestMessageLimit,
          ...(history === 'latest' ? { direction: 'latest' as const } : {})
        })
        if (
          result.kind === 'error' &&
          result.error.code === 'invalid-input' &&
          history === 'latest' &&
          !more
        ) {
          history = 'legacy'
          result = await bridge.listMessages({ ...input, limit: historyPageLimit })
        }
        if (result.kind !== 'ok' || !page) {
          return result
        }
        return { kind: 'ok', value: mergePages(page, result.value, more, history) }
      },
      (messages) => {
        if (
          messages.kind === 'error' &&
          ['forbidden', 'not-found', 'room-access-revoked'].includes(messages.error.code)
        ) {
          runtime.denyRoomAccess(messages.error)
          return
        }
        if (messages.kind === 'error' && page) {
          set({ actionError: messages.error })
          return
        }
        set({ messages, messageHistory: history })
        if (messages.kind === 'ready') {
          onLoaded()
        }
      },
      'conversation'
    )
  }
  return (more = false): Promise<void> => {
    if (flight?.valid()) {
      if (more) {
        flight.more = true
      } else {
        flight.refresh = true
      }
      return flight.promise
    }
    const current = {
      valid: runtime.capture('conversation'),
      promise: Promise.resolve(),
      more,
      refresh: !more
    }
    flight = current
    current.promise = (async () => {
      while (current.valid() && (current.more || current.refresh)) {
        const loadMore = current.more
        if (loadMore) {
          current.more = false
        } else {
          current.refresh = false
        }
        await readPage(loadMore)
      }
      if (flight === current) {
        flight = null
      }
    })()
    return current.promise
  }
}

function mergePages(
  previous: MessagePage,
  incoming: MessagePage,
  more: boolean,
  history: 'latest' | 'legacy'
): MessagePage {
  const entries = new Map<string, Message>(previous.items.map((item) => [item.id, item]))
  incoming.items.forEach((item) => entries.set(item.id, item))
  const items = [...entries.values()].sort((left, right) => left.sequence - right.sequence)
  const firstIncoming = incoming.items[0]
  const lastPrevious = previous.items.at(-1)
  // A long offline gap needs the new window's cursor to recover the missing middle.
  const gap =
    history === 'latest' &&
    firstIncoming &&
    lastPrevious &&
    firstIncoming.sequence > lastPrevious.sequence + 1
  return {
    items,
    ...(incoming.activeTurnId !== undefined && { activeTurnId: incoming.activeTurnId }),
    nextCursor:
      more || !previous.items.length || gap
        ? incoming.nextCursor
        : (previous.nextCursor ?? (history === 'legacy' ? incoming.nextCursor : null))
  }
}
