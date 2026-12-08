import type { ReactNode } from 'react'
import type { NativeChatStructuredViewProps } from '../../native-chat-view-types'
import { NativeChatSecretRequestForm } from '../../NativeChatSecretRequest'
import { NativeChatDock } from './NativeChatDock'

export function NativeChatStructuredDock({
  pane,
  shown,
  children
}: {
  pane: Pick<NativeChatStructuredViewProps, 'isVisible' | 'isFocusedGroup' | 'target' | 'sessionId'>
  shown: boolean
  children: ReactNode
}) {
  return (
    <NativeChatDock
      shown={shown}
      active={pane.isVisible}
      keepFloatingTerminalTriggerClear={pane.isVisible}
    >
      {pane.isVisible && pane.isFocusedGroup ? (
        <NativeChatSecretRequestForm target={pane.target} sessionId={pane.sessionId} />
      ) : null}
      {children}
    </NativeChatDock>
  )
}
