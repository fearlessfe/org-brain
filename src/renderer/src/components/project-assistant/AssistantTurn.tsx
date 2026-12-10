import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  isActiveTurn,
  type AssistantState,
  type TurnView
} from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantError } from './AssistantFeedback'
import { AssistantResponse } from './AssistantResponse'
export function AssistantTurn({
  store,
  state: assistantState,
  view,
  busy,
  readOnly
}: {
  store: ProjectAssistantStore
  state?: AssistantState
  view: TurnView
  busy: boolean
  readOnly: boolean
}) {
  const t = useTranslate()
  const state = view.turn.attempt.state
  const completed = state.kind === 'completed'
  const active = isActiveTurn(view.turn)
  return (
    <div className="space-y-3 pt-6 sm:pt-8">
      {view.savedContextVersion !== null && (
        <p role="status" className="text-sm">
          {t('projectAssistant.contextSaved', 'Context saved as version {{version}}.', {
            version: view.savedContextVersion
          })}
        </p>
      )}
      {!completed && (
        <>
          <p role="status" className="text-xs text-muted-foreground">
            {turnLabel(state.kind, t)}
          </p>
          {Boolean(view.text || view.parts?.length) && (
            <div className="min-w-0 break-words">
              <AssistantResponse
                text={view.text}
                parts={view.parts}
                growing={active}
                store={store}
                state={assistantState}
                readOnly={readOnly}
              />
            </div>
          )}
        </>
      )}
      {state.kind === 'failed' && <AssistantError error={state.error} />}
      {view.streamError && (
        <AssistantError
          error={view.streamError}
          retry={() => {
            void store.reconnect()
          }}
        />
      )}
      {view.savedContextVersion !== null &&
        (state.kind === 'failed' || state.kind === 'interrupted' || state.kind === 'cancelled') && (
          <p className="text-sm">
            {t(
              'projectAssistant.savedButFailed',
              'Your context was saved. This answer did not finish.'
            )}
          </p>
        )}
      <div className="flex gap-2">
        {!active && !completed && (
          <Button
            variant="outline"
            size="sm"
            disabled={busy || readOnly}
            onClick={() => {
              void store.retry()
            }}
          >
            {t('projectAssistant.retryGeneration', 'Retry generation')}
          </Button>
        )}
        {view.streamError && (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              void store.reconnect()
            }}
          >
            {t('projectAssistant.reconnect', 'Reconnect without regenerating')}
          </Button>
        )}
      </div>
    </div>
  )
}
function turnLabel(
  kind: TurnView['turn']['attempt']['state']['kind'],
  t: Translate = translate
): string {
  switch (kind) {
    case 'queued':
      return t('projectAssistant.queued', 'Waiting to generate…')
    case 'extracting':
      return t('projectAssistant.preparing', 'Preparing context…')
    case 'streaming':
      return t('projectAssistant.generating', 'Generating…')
    case 'completed':
      return t('projectAssistant.completed', 'Completed')
    case 'cancelled':
      return t('projectAssistant.stopped', 'Stopped. Partial output is not a completed answer.')
    case 'interrupted':
      return t(
        'projectAssistant.interrupted',
        'Generation was interrupted. Partial output is retained.'
      )
    case 'failed':
      return t('projectAssistant.failed', 'Generation failed. Partial output is retained.')
  }
}
