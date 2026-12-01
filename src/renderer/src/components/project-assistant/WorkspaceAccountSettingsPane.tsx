import { useEffect, useRef } from 'react'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantAuth } from './AssistantAuth'
import { AssistantAccount } from './AssistantAccount'
import { AssistantError, AssistantResource } from './AssistantFeedback'
import { useAssistantState, useProjectAssistantContext } from './ProjectAssistantProvider'

export function WorkspaceAccountSettingsPane() {
  const store = useProjectAssistantContext()
  const t = useTranslate()
  if (!store) {
    return (
      <p>
        {t(
          'projectAssistant.unavailable',
          'This feature is not available on the connected service yet.'
        )}
      </p>
    )
  }
  return <WorkspaceAccountContent store={store} />
}

function WorkspaceAccountContent({ store }: { store: ProjectAssistantStore }) {
  const state = useAssistantState(store)
  const identity = state.session.kind === 'ready' ? state.session.value.kind : null
  const previousIdentity = useRef(identity)
  useEffect(() => {
    const justSignedIn = previousIdentity.current === 'signed-out' && identity === 'signed-in'
    previousIdentity.current = identity
    const app = useAppStore.getState()
    if (
      justSignedIn &&
      app.activeView === 'settings' &&
      app.previousViewBeforeSettings === 'project-assistant'
    ) {
      app.closeSettingsPage()
    }
  }, [identity])
  return (
    <AssistantResource resource={state.session} retry={() => void store.start()}>
      {(session) =>
        session.kind === 'signed-out' ? (
          <AssistantAuth store={store} state={state} />
        ) : (
          <div key={session.subject} className="space-y-2">
            <AssistantAccount
              store={store}
              email={session.email}
              subject={session.subject}
              busy={state.pending !== null}
            />
            {state.actionError && <AssistantError error={state.actionError} />}
          </div>
        )
      }
    </AssistantResource>
  )
}
