import { useLayoutEffect, useRef } from 'react'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'

export function useAssistantTranscriptScroll(state: AssistantState, store: ProjectAssistantStore) {
  const transcript = useRef<HTMLDivElement>(null)
  const previousFirst = useRef<HTMLElement | null>(null)
  const previousTop = useRef(0)
  const followLatest = useRef(true)
  const loadingEarlier = useRef(false)
  const page = state.messages.kind === 'ready' ? state.messages.value : null
  const first = page?.items[0]?.id
  const last = page?.items.at(-1)?.id

  useLayoutEffect(() => {
    const node = transcript.current
    const anchor = previousFirst.current
    const current = first ? document.getElementById(`assistant-message-${first}`) : null
    if (node && current && anchor && anchor !== current && node.contains(anchor)) {
      // Both rows share an offset parent. Their distance is exactly the height prepended.
      node.scrollTop += anchor.offsetTop - current.offsetTop
      previousTop.current = node.scrollTop
    }
    previousFirst.current = current
  }, [first])

  useLayoutEffect(() => {
    const node = transcript.current
    if (followLatest.current && node) {
      node.scrollTop = node.scrollHeight
      previousTop.current = node.scrollTop
    }
  }, [last, state.turn])

  function loadEarlierNearTop(node: HTMLDivElement) {
    if (
      node.scrollTop > 160 ||
      state.messageHistory !== 'latest' ||
      !page?.nextCursor ||
      loadingEarlier.current
    ) {
      return
    }
    loadingEarlier.current = true
    followLatest.current = false
    void store.loadMessages(true).finally(() => {
      loadingEarlier.current = false
    })
  }

  function onScroll(node: HTMLDivElement) {
    const movedUp = node.scrollTop < previousTop.current
    previousTop.current = node.scrollTop
    followLatest.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80
    if (movedUp) {
      loadEarlierNearTop(node)
    }
  }

  return { transcript, onScroll, loadEarlierNearTop }
}
