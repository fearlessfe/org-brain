import { createNonSecureContextUuid as createBrowserUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { ArrowUp, Square } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import {
  MAX_MESSAGE_IMAGES,
  parseRoomCliRequest,
  RoomCliStagesSchema,
  suggestRoomCliRequest,
  supportsLocalDispatch,
  supportsRoomCli,
  supportsRoomChatQueue,
  type TurnMode
} from '@orca-cloud/project-assistant-contract'
import { AssistantComposerTextarea } from './AssistantComposerTextarea'
import { RoomAgentPicker, roomAgentName } from './RoomAgentPicker'
import { useRoomTargetChoice } from './RoomTargetChoice'
import { AssistantLocalExecutionBar } from './AssistantLocalExecutionBar'
import { AssistantComposerActions } from './AssistantComposerActions'
import { pastedImageFiles } from './assistant-image-preparation'
import { AssistantDraftImages, useAssistantDraftImages } from './AssistantMessageImages'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { SecuritySurface } from '@/components/ui/security-surface'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { useAgentMentions } from './assistant-agent-mention'
import { isActiveTurn, type AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
export function AssistantComposer({
  store,
  state,
  readOnly,
  sharedRoom,
  mode,
  setMode
}: {
  store: ProjectAssistantStore
  state: AssistantState
  readOnly: boolean
  sharedRoom?: boolean
  mode: TurnMode
  setMode: (mode: TurnMode) => void
}) {
  const t = useTranslate()
  const id = useId()
  const { drafts } = store
  const { text, picked, target, retry } = useSyncExternalStore(drafts.subscribe, () =>
    drafts.read(state)
  )
  const setText = (next: string | ((previous: string) => string)) => {
    const value = typeof next === 'function' ? next(text) : next
    const nextTask = !picked && target ? parseRoomCliRequest(value) : null
    const resetTarget =
      !picked && target && (!nextTask || nextTask.host !== parseRoomCliRequest(text)?.host)
    drafts.edit(state, { text: value, ...(resetTarget && { target: undefined }) })
  }
  const fileInputRef = useRef<HTMLInputElement>(null)
  const draftImages = useAssistantDraftImages(readOnly)
  const { images, attaching } = draftImages
  const currentMode = useRef(mode)
  useLayoutEffect(() => {
    currentMode.current = mode
  }, [mode])
  const { projectId, conversationId } = state
  useLayoutEffect(() => {
    if (mode.kind !== 'chat' && (picked || target)) {
      drafts.edit(state, { picked: null, target: undefined })
    }
  }, [drafts, mode.kind, state, picked, target])
  useLayoutEffect(
    () => () => {
      // Plan requests must never reopen in a regular chat.
      if (currentMode.current.kind !== 'chat') {
        drafts.remove((project, room) => project === projectId && room === conversationId)
      }
    },
    [drafts, projectId, conversationId]
  )
  const request = useRef<{ fingerprint: string; requestId: string } | null>(retry ?? null)
  const currentPlan =
    mode.kind === 'revise-plan' && state.plans.kind === 'ready'
      ? state.plans.value.items.find((plan) => plan.id === mode.planId)
      : null
  const staleRevision =
    mode.kind === 'revise-plan' &&
    currentPlan !== null &&
    currentPlan !== undefined &&
    currentPlan.currentVersion !== mode.expectedPlanVersion
  const active =
    state.turn !== null &&
    state.turn.turn.conversationId === state.conversationId &&
    isActiveTurn(state.turn.turn)
  const busy = state.pending !== null || active
  const canQueue =
    sharedRoom &&
    mode.kind === 'chat' &&
    state.turn?.turn.mode.kind === 'chat' &&
    state.capabilities?.kind === 'ready' &&
    supportsRoomChatQueue(state.capabilities.value)
  const sendBusy = state.pending !== null || (active && !canQueue)
  const showStop = active && (!canQueue || (!text.trim() && images.length === 0))
  const canRunCli =
    !readOnly &&
    mode.kind === 'chat' &&
    images.length === 0 &&
    state.capabilities?.kind === 'ready' &&
    supportsRoomCli(state.capabilities.value) &&
    state.session.kind === 'ready' &&
    state.session.value.kind === 'signed-in' &&
    state.selectedProject?.status === 'active'
  const canUseLocalDispatch =
    !readOnly &&
    mode.kind === 'chat' &&
    state.capabilities?.kind === 'ready' &&
    supportsLocalDispatch(state.capabilities.value) &&
    state.session.kind === 'ready' &&
    state.session.value.kind === 'signed-in' &&
    state.selectedProject?.status === 'active'
  const messageText = picked && mode.kind === 'chat' ? `@${picked.agent} ${text}` : text
  const cli = canRunCli ? parseRoomCliRequest(messageText) : null
  const roomTarget = useRoomTargetChoice(state, store, cli, sendBusy, target, picked?.hostId)
  const suggestion = canRunCli && !picked ? suggestRoomCliRequest(text) : null
  const invalidTask = Boolean(
    (picked && !cli) || (cli && !RoomCliStagesSchema.safeParse(cli.stages).success)
  )
  const attachDisabled = Boolean(cli || picked || attaching || images.length >= MAX_MESSAGE_IMAGES)
  const { agents, findingAgents, refreshMentionAgents } = useAgentMentions(store, state, canRunCli)
  const sendDisabled =
    sendBusy ||
    roomTarget.required ||
    invalidTask ||
    attaching ||
    readOnly ||
    staleRevision ||
    (!text.trim() && images.length === 0) ||
    !state.conversationId ||
    (mode.kind === 'new-plan' && !mode.title.trim())
  const submit = async (message = messageText) => {
    if (sendDisabled || !state.conversationId || store.getState() !== state) {
      return
    }
    const attached = images.map(({ mediaType, data }) => ({ mediaType, data }))
    const fingerprint = JSON.stringify({
      text: message,
      images: attached,
      mode,
      conversationId: state.conversationId,
      target: roomTarget.target,
      localExecution: state.localExecution
    })
    if (request.current?.fingerprint !== fingerprint) {
      request.current = { fingerprint, requestId: createBrowserUuid() }
    }
    drafts.edit(state, {
      retry: attached.length
        ? { requestId: request.current.requestId, fingerprint: '' }
        : request.current
    })
    if (
      await store.submit(
        {
          conversationId: state.conversationId,
          text: message,
          ...(attached.length ? { images: attached } : {}),
          mode,
          requestId: request.current.requestId
        },
        roomTarget.target
      )
    ) {
      draftImages.clear()
      request.current = null
      if (mode.kind !== 'chat' && currentMode.current === mode) {
        setMode({ kind: 'chat' })
      }
    }
  }
  return (
    <form
      className="mx-auto w-full max-w-4xl shrink-0 space-y-3 px-2 pt-3 pb-2 sm:px-6"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <div className={mode.kind === 'chat' ? 'sr-only' : 'flex flex-wrap items-center gap-2'}>
        <Label htmlFor={id}>
          {mode.kind === 'chat'
            ? t('projectAssistant.message', 'Message')
            : mode.kind === 'new-plan'
              ? t('projectAssistant.planRequest', 'Plan request')
              : t('projectAssistant.revisionRequest', 'Revision request')}
        </Label>
        {mode.kind !== 'chat' && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => setMode({ kind: 'chat' })}
          >
            {t('projectAssistant.backToChat', 'Back to chat')}
          </Button>
        )}
      </div>
      {mode.kind === 'new-plan' && (
        <div className="space-y-2">
          <Label htmlFor={`${id}-plan`}>{t('projectAssistant.planTitle', 'Plan title')}</Label>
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
          {t(
            'projectAssistant.reviseVersion',
            'Revise plan version {{version}}. The original version will be kept.',
            { version: mode.expectedPlanVersion }
          )}
        </p>
      )}
      {staleRevision && (
        <p role="status" className="text-sm text-muted-foreground">
          {t(
            'projectAssistant.revisionChanged',
            'This plan has a newer version. Open it in Plans and choose Revise this version; your draft stays here.'
          )}
        </p>
      )}
      {suggestion && (
        <SecuritySurface>
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {[suggestion.host, ...suggestion.stages.map((stage) => stage.agent)]
                .filter(Boolean)
                .join(' → ')}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={readOnly || sendBusy}
              onClick={() =>
                void submit(
                  [
                    ...(suggestion.host ? [`@host ${suggestion.host}`] : []),
                    ...suggestion.stages.map((stage) => `@${stage.agent} ${stage.instruction}`)
                  ].join('\n')
                )
              }
            >
              {t('projectAssistant.runOnPairedHost', 'Run on paired host')}
            </Button>
          </div>
        </SecuritySurface>
      )}
      {invalidTask && text.trim() && cli?.stages.at(-1)?.instruction !== '' && (
        <p role="alert" className="text-xs text-destructive">
          {cli
            ? t(
                'projectAssistant.taskInvalid',
                'Use up to 8 steps with 1–12,000 characters per instruction.'
              )
            : t(
                'projectAssistant.taskAgentUnavailable',
                'Agent unavailable. Choose another agent or refresh.'
              )}
        </p>
      )}
      {draftImages.error && (
        <p role="alert" className="text-xs text-destructive">
          {draftImages.error}
        </p>
      )}

      <AssistantDraftImages images={images} disabled={sendBusy} onRemove={draftImages.remove} />
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/gif,image/webp"
        multiple
        className="hidden"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? [])
          event.target.value = ''
          void draftImages.addFiles(files)
        }}
      />
      <div className="relative rounded-xl border border-border bg-background p-2 shadow-xs focus-within:ring-2 focus-within:ring-ring">
        <AssistantComposerTextarea
          id={id}
          value={text}
          onChange={setText}
          disabled={readOnly}
          required={images.length === 0}
          placeholder={
            picked
              ? t('projectAssistant.agentTaskPrompt', 'Describe a task for {{agent}}', {
                  agent: roomAgentName(picked.agent)
                })
              : t('projectAssistant.sendMessage', 'Send a message')
          }
          mentionEnabled={canRunCli && !picked}
          onMentionOpen={refreshMentionAgents}
          findingAgents={findingAgents}
          agents={agents}
          onPaste={(event) => {
            const pasted = pastedImageFiles(event.clipboardData?.items)
            if (pasted.length > 0) {
              event.preventDefault()
              if (!attachDisabled) {
                void draftImages.addFiles(pasted)
              }
            }
          }}
          onEnter={() => void submit()}
        />
        <div className="flex items-end gap-1.5">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
            <AssistantComposerActions
              disabled={busy || readOnly}
              attachDisabled={attachDisabled}
              sendBusy={readOnly || sendBusy}
              attach={() => fileInputRef.current?.click()}
              plan={() => setMode({ kind: 'new-plan', title: '' })}
              agents={picked ? [] : agents}
              setText={setText}
            />
            {(picked || (canRunCli && !cli)) && (
              <RoomAgentPicker
                state={state}
                value={picked}
                disabled={sendBusy || readOnly || attaching}
                onChange={(choice) => {
                  drafts.edit(state, {
                    picked: choice,
                    target: picked?.hostId === choice?.hostId ? target : undefined
                  })
                }}
                refresh={refreshMentionAgents}
                finding={findingAgents}
                inputId={id}
              />
            )}
            {cli && (!picked || cli.stages.length > 1) && (
              <span className="max-w-full truncate px-2 text-xs font-medium">
                {cli.stages.map(({ agent }) => roomAgentName(agent)).join(' → ')}
              </span>
            )}
            {roomTarget.choice}
            {canUseLocalDispatch && !cli && !picked && (
              <AssistantLocalExecutionBar store={store} state={state} busy={busy} />
            )}
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              {showStop ? (
                <Button
                  type="button"
                  variant="conversation"
                  size="icon-round"
                  aria-label={t('projectAssistant.stop', 'Stop')}
                  disabled={state.pending !== null}
                  onClick={() => {
                    void store.cancel()
                  }}
                >
                  <Square />
                </Button>
              ) : (
                <Button
                  type="submit"
                  variant="conversation"
                  size="icon-round"
                  aria-label={t('projectAssistant.send', 'Send')}
                  disabled={sendDisabled}
                >
                  <ArrowUp />
                </Button>
              )}
            </TooltipTrigger>
            <TooltipContent>
              {showStop ? t('projectAssistant.stop', 'Stop') : t('projectAssistant.send', 'Send')}
            </TooltipContent>
          </Tooltip>
        </div>
      </div>
    </form>
  )
}
