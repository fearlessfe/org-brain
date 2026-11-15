import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { isActiveTurn, type TurnView } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantError } from './AssistantFeedback'
import { AssistantMarkdown } from './AssistantMarkdown'
export function AssistantTurn({
  store,
  view,
  busy,
  readOnly
}: {
  store: ProjectAssistantStore
  view: TurnView
  busy: boolean
  readOnly: boolean
}) {
  const state = view.turn.attempt.state
  const completed = state.kind === 'completed'
  const active = isActiveTurn(view.turn)
  return (
    <div className="space-y-3 pt-6 sm:pt-8">
      {view.savedContextVersion !== null && (
        <p role="status" className="text-sm">
          {translate('projectAssistant.contextSaved', 'Context saved as version {{version}}.', {
            version: view.savedContextVersion
          })}
        </p>
      )}
      {!completed && (
        <>
          <p role="status" className="text-xs text-muted-foreground">
            {turnLabel(state.kind)}
          </p>
          {view.text && (
            <div className="min-w-0 break-words">
              <AssistantMarkdown text={view.text} growing={active} />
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
            {translate(
              'projectAssistant.savedButFailed',
              'Your context was saved. This answer did not finish.'
            )}
          </p>
        )}
      {(state.kind === 'streaming' || completed) && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            if (state.kind === 'streaming') {
              void store.showSnapshot(state.snapshotId)
            } else {
              void store.showTurnSnapshot(view.turn.id)
            }
          }}
        >
          {translate('projectAssistant.viewInput', 'View generation input')}
        </Button>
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
            {translate('projectAssistant.retryGeneration', 'Retry generation')}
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
            {translate('projectAssistant.reconnect', 'Reconnect without regenerating')}
          </Button>
        )}
      </div>
    </div>
  )
}
function turnLabel(kind: TurnView['turn']['attempt']['state']['kind']): string {
  switch (kind) {
    case 'queued':
      return translate('projectAssistant.queued', 'Waiting to generate…')
    case 'extracting':
      return translate('projectAssistant.preparing', 'Preparing context…')
    case 'streaming':
      return translate('projectAssistant.generating', 'Generating…')
    case 'completed':
      return translate('projectAssistant.completed', 'Completed')
    case 'cancelled':
      return translate(
        'projectAssistant.stopped',
        'Stopped. Partial output is not a completed answer.'
      )
    case 'interrupted':
      return translate(
        'projectAssistant.interrupted',
        'Generation was interrupted. Partial output is retained.'
      )
    case 'failed':
      return translate('projectAssistant.failed', 'Generation failed. Partial output is retained.')
  }
}
