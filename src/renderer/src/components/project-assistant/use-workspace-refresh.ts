import { useEffect } from 'react'
import {
  installWindowVisibilityInterval,
  isWindowVisible
} from '@/lib/window-activity/window-visibility-interval'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'

export function useWorkspaceStartup(
  store: ProjectAssistantStore,
  session: AssistantState['session']
) {
  const subject =
    session.kind === 'ready' && session.value.kind === 'signed-in' ? session.value.subject : null
  useEffect(() => {
    if (!subject) {
      return
    }
    let untouched = true
    const cancel = () => {
      untouched = false
    }
    const stopTracking = () => {
      cancel()
      window.removeEventListener('pointerdown', cancel, true)
      window.removeEventListener('keydown', cancel, true)
    }
    const probe = async () => {
      await store.probeWorkCapabilities()
      const status = store.getState().workCapabilities
      if (untouched && status.kind === 'ready') {
        await store.restoreWorkspacePage(() => untouched)
      }
      if (status.kind !== 'error' || !status.error.retryable) {
        stopTracking()
      }
    }
    const retry = () => {
      const status = store.getState().workCapabilities
      if (status.kind === 'error' && status.error.retryable) {
        void probe()
      }
    }
    window.addEventListener('pointerdown', cancel, true)
    window.addEventListener('keydown', cancel, true)
    window.addEventListener('online', retry)
    window.addEventListener('focus', retry)
    void probe()
    return () => {
      stopTracking()
      window.removeEventListener('online', retry)
      window.removeEventListener('focus', retry)
    }
  }, [store, subject])
}

export function installWorkRefresh(intervalMs: number, run: (initial: boolean) => void) {
  let initial = true
  const refresh = () => {
    if (isWindowVisible()) {
      run(initial)
      initial = false
    }
  }
  const stop = installWindowVisibilityInterval({ run: refresh, intervalMs })
  window.addEventListener('online', refresh)
  window.addEventListener('focus', refresh)
  return () => {
    stop()
    window.removeEventListener('online', refresh)
    window.removeEventListener('focus', refresh)
  }
}

export function useWorkBadge(store: ProjectAssistantStore, state: AssistantState) {
  const enabled =
    state.workCapabilities.kind === 'ready' && state.workCapabilities.value.personalWork
  const { workspacePage, workRevision, roomAccessRevision } = state
  useEffect(() => {
    if (!enabled || workspacePage === 'work') {
      return
    }
    let latest: symbol | null = null
    const count = async () => {
      const ticket = Symbol()
      latest = ticket
      const valid = store.captureWorkspacePage()
      const result = await store.listMyWork({ countOnly: true })
      if (ticket === latest && valid() && store.getState().workRevision === workRevision) {
        store.setWorkCount(result.kind === 'ok' ? result.value.badgeCount : null)
      }
    }
    const stop = installWorkRefresh(60_000, () => void count())
    return () => {
      latest = null
      stop()
    }
  }, [store, enabled, workspacePage, workRevision, roomAccessRevision])
}
