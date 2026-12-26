import { useFocusEffect } from 'expo-router'
import { useMemo, useRef, useState } from 'react'
import { chatPaneKey } from '../../../src/shared/agent-session/view/chat-pane-address'
import { recomputeOn } from '../hooks/recompute-on'
import { openMobileStructuredSession } from '../session/native-chat/agent-session/open-mobile-structured-session'
import { mobileStructuredSessionOpenMessage } from '../session/native-chat/agent-session/mobile-structured-session-open-message'
import type { StructuredSessionOpenFailure } from '../../../src/shared/agent-session/view/open-structured-agent-session'
import { useOpenMobileSession } from '../session/use-open-mobile-session'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { DeviceWorkspaceDispatchTarget } from './device-execution-host-resolver'

export function useDispatchSession({
  client,
  pairedHostId,
  target,
  agentName
}: {
  client: RpcClient | null
  pairedHostId: string | undefined
  target: DeviceWorkspaceDispatchTarget | null
  agentName: string
}) {
  const openMobileSession = useOpenMobileSession()
  const opening = useRef<AbortController | null>(null)
  const [openingSession, setOpeningSession] = useState(false)
  const [openError, setOpenError] = useState<string | null>(null)
  useFocusEffect(
    useMemo(
      () =>
        recomputeOn([client, pairedHostId, target], () => () => {
          setOpeningSession(false)
          setOpenError(null)
          return () => {
            opening.current?.abort()
            opening.current = null
          }
        }),
      [client, pairedHostId, target]
    )
  )

  const openSession = async () => {
    if (!pairedHostId || !client || !target || opening.current) {
      return
    }
    const route = { hostId: pairedHostId, name: target.worktreeName, standalone: true }
    if (!target.sessionId) {
      openMobileSession({ ...route, worktreeId: target.worktreeId })
      return
    }
    const controller = new AbortController()
    opening.current = controller
    setOpeningSession(true)
    setOpenError(null)
    try {
      const result = await openMobileStructuredSession({
        client,
        source: {
          kind: 'history',
          structuredSession: { workspaceId: target.worktreeId, sessionId: target.sessionId },
          agent: agentName === 'auto' ? undefined : agentName
        },
        current: () => opening.current === controller,
        signal: controller.signal
      })
      if (controller.signal.aborted) {
        return
      }
      if (result.kind === 'opened') {
        openMobileSession({
          ...route,
          worktreeId: result.target.worktreeId,
          paneKey: chatPaneKey(result.target.sessionId)
        })
      } else if (result.kind === 'failed') {
        const { reason, surface, workspaceKind }: StructuredSessionOpenFailure = result.failure
        setOpenError(mobileStructuredSessionOpenMessage(reason, agentName, surface, workspaceKind))
      } else if (result.kind !== 'superseded') {
        setOpenError(mobileStructuredSessionOpenMessage('unknown', agentName))
      }
    } catch {
      if (!controller.signal.aborted) {
        setOpenError(mobileStructuredSessionOpenMessage('unreachable', agentName))
      }
    } finally {
      if (opening.current === controller) {
        opening.current = null
        setOpeningSession(false)
      }
    }
  }

  return { openingSession, openSession, openError }
}
