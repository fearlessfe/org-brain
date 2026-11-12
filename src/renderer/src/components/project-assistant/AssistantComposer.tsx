import { createBrowserUuid } from '@/lib/browser-uuid'
import { useId, useRef, useState } from 'react'
import type { TurnMode } from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import { isActiveTurn, type AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
export function AssistantComposer({
  store,
  state,
  readOnly,
  mode,
  setMode
}: {
  store: ProjectAssistantStore
  state: AssistantState
  readOnly: boolean
  mode: TurnMode
  setMode: (mode: TurnMode) => void
}) {
  const id = useId()
  const [text, setText] = useState('')
  const currentMode = useRef(mode)
  currentMode.current = mode
  const request = useRef<{ fingerprint: string; requestId: string } | null>(null)
  const currentPlan =
    mode.kind === 'revise-plan' && state.plans.kind === 'ready'
      ? state.plans.value.items.find((plan) => plan.id === mode.planId)
      : null
  const staleRevision =
    mode.kind === 'revise-plan' &&
    currentPlan !== null &&
    currentPlan !== undefined &&
    currentPlan.currentVersion !== mode.expectedPlanVersion
  const busy = state.pending !== null || (state.turn !== null && isActiveTurn(state.turn.turn))
  const submit = async () => {
    if (busy || readOnly || staleRevision || !text.trim() || !state.conversationId) {
      return
    }
    const fingerprint = JSON.stringify({ text, mode, conversationId: state.conversationId })
    if (request.current?.fingerprint !== fingerprint) {
      request.current = { fingerprint, requestId: createBrowserUuid() }
    }
    if (
      await store.submit({
        conversationId: state.conversationId,
        text,
        mode,
        requestId: request.current.requestId
      })
    ) {
      setText((current) => (current === text ? '' : current))
      request.current = null
      if (mode.kind !== 'chat' && currentMode.current === mode) {
        setMode({ kind: 'chat' })
      }
    }
  }
  return (
    <form
      className="space-y-3 border-t border-border pt-4"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor={id}>
          {mode.kind === 'chat'
            ? translate('projectAssistant.message', 'Message')
            : mode.kind === 'new-plan'
              ? translate('projectAssistant.planRequest', 'Plan request')
              : translate('projectAssistant.revisionRequest', 'Revision request')}
        </Label>
        {mode.kind !== 'chat' && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => setMode({ kind: 'chat' })}
          >
            {translate('projectAssistant.backToChat', 'Back to chat')}
          </Button>
        )}
      </div>
      {mode.kind === 'new-plan' && (
        <div className="space-y-2">
          <Label htmlFor={`${id}-plan`}>
            {translate('projectAssistant.planTitle', 'Plan title')}
          </Label>
          <Input
            id={`${id}-plan`}
            required
            maxLength={200}
            value={mode.title}
            onChange={(event) => setMode({ kind: 'new-plan', title: event.target.value })}
            disabled={busy || readOnly}
          />
        </div>
      )}
      {mode.kind === 'revise-plan' && (
        <p className="text-xs text-muted-foreground">
          {translate(
            'projectAssistant.reviseVersion',
            'Revise plan version {{version}}. The original version will be kept.',
            { version: mode.expectedPlanVersion }
          )}
        </p>
      )}
      {staleRevision && (
        <p role="status" className="text-sm text-muted-foreground">
          {translate(
            'projectAssistant.revisionChanged',
            'This plan has a newer version. Open it in Plans and choose Revise this version; your draft stays here.'
          )}
        </p>
      )}
      <Textarea
        id={id}
        rows={4}
        required
        maxLength={48000}
        value={text}
        onChange={(event) => setText(event.target.value)}
        disabled={readOnly}
        onKeyDown={(event) => {
          const modifier = navigator.userAgent.includes('Mac') ? event.metaKey : event.ctrlKey
          if (event.key === 'Enter' && modifier && !event.nativeEvent.isComposing) {
            event.preventDefault()
            void submit()
          }
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          disabled={
            busy ||
            readOnly ||
            staleRevision ||
            !text.trim() ||
            (mode.kind === 'new-plan' && !mode.title.trim())
          }
        >
          {translate('projectAssistant.send', 'Send')}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy || readOnly}
          onClick={() => setMode({ kind: 'new-plan', title: '' })}
        >
          {translate('projectAssistant.generatePlan', 'Generate a plan')}
        </Button>
        <span className="text-xs text-muted-foreground">
          {translate('projectAssistant.draftNotice', 'Unsent text stays here while you reconnect.')}
        </span>
      </div>
    </form>
  )
}
