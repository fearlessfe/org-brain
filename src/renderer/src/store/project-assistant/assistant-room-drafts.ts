import type { ConversationId, ProjectId } from '@orca-cloud/project-assistant-contract'
import type { RoomCliAgent } from '../../../../shared/project-assistant-agent-mention'
import type { AssistantState } from './assistant-state'

export type RoomAgentChoice = { agent: RoomCliAgent; hostId: string }
export type RoomTaskLocation = { hostId: string; value: string }
export type RoomDraft = {
  text: string
  picked: RoomAgentChoice | null
  target?: RoomTaskLocation
  retry?: { fingerprint: string; requestId: string }
}
const emptyDraft: RoomDraft = { text: '', picked: null }

function key(state: AssistantState) {
  const { projectId, conversationId, session } = state
  return state.messages.kind === 'ready' &&
    session.kind === 'ready' &&
    session.value.kind === 'signed-in' &&
    projectId &&
    conversationId
    ? JSON.stringify([session.value.subject, projectId, conversationId])
    : null
}

// Keep keystrokes local to the composer, outside the workspace's render subscription.
export function createAssistantRoomDrafts(current: () => AssistantState) {
  const rooms = new Map<
    string,
    { projectId: ProjectId; conversationId: ConversationId; draft: RoomDraft }
  >()
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach((listener) => listener())
  const read = (state: AssistantState) => rooms.get(key(state) ?? '')?.draft ?? emptyDraft

  function remove(match: (projectId: ProjectId, conversationId: ConversationId) => boolean) {
    const before = rooms.size
    for (const [id, room] of rooms) {
      if (match(room.projectId, room.conversationId)) {
        rooms.delete(id)
      }
    }
    if (before !== rooms.size) {
      notify()
    }
  }

  return {
    read,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    edit(state: AssistantState, patch: Partial<RoomDraft>) {
      const { projectId, conversationId } = state
      const id = key(state)
      if (!id || !projectId || !conversationId || key(current()) !== id) {
        return
      }
      const draft = { ...read(state), retry: undefined, ...patch }
      if (draft.text || draft.picked) {
        rooms.set(id, { projectId, conversationId, draft })
      } else {
        rooms.delete(id)
      }
      notify()
    },
    accepted(state: AssistantState, requestId: string) {
      const id = key(state)
      if (id && rooms.get(id)?.draft.retry?.requestId === requestId) {
        rooms.delete(id)
        notify()
      }
    },
    remove
  }
}
