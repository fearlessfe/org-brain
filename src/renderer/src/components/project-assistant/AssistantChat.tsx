import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { isWorkspaceAgentConversation, type TurnMode } from '@orca-cloud/project-assistant-contract'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { actorLabel } from './TeamMembership'
import { PersonalConnectors } from './PersonalConnectors'
import { AssistantComposer } from './AssistantComposer'
import { AssistantEmpty, AssistantResource } from './AssistantFeedback'
import { AssistantMessageImages } from './AssistantMessageImages'
import { AssistantResponse } from './AssistantResponse'
import { AssistantTurn } from './AssistantTurn'
import { AssistantUserRequest } from './AssistantUserRequest'
import { LocalDispatchCard } from './LocalDispatchCard'
import { ConversationRepositoryCandidatesBar } from './ConversationRepositoryCandidatesBar'
import { useAssistantTranscriptScroll } from './use-assistant-transcript-scroll'

export function AssistantChat({
  store,
  state,
  readOnly,
  canManageRepositories = false,
  mode,
  setMode
}: {
  store: ProjectAssistantStore
  state: AssistantState
  readOnly: boolean
  canManageRepositories?: boolean
  mode: TurnMode
  setMode: (mode: TurnMode) => void
}) {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const room =
    state.conversations.kind === 'ready'
      ? state.conversations.value.items.find((item) => item.id === state.conversationId)
      : undefined
  const dispatchTarget =
    state.workDispatch && state.localDispatches.kind === 'ready'
      ? state.localDispatches.value.items.find(
          (item) => item.id === state.workDispatch && item.conversationId === state.conversationId
        )
      : null
  const busy = state.pending !== null
  const workspaceAgent = room !== undefined && isWorkspaceAgentConversation(room)
  const { transcript, onScroll, loadEarlierNearTop } = useAssistantTranscriptScroll(state, store)
  return (
    <section
      className="flex min-h-0 flex-1 flex-col"
      aria-label={t('projectAssistant.conversation', 'Conversation')}
    >
      {!state.conversationId ? (
        <AssistantEmpty>
          {t('projectAssistant.startConversation', 'Choose or create a room.')}
        </AssistantEmpty>
      ) : (
        <>
          {dispatchTarget && (
            <Dialog
              open
              onOpenChange={(open) => {
                if (!open) {
                  store.setWorkDispatch(null)
                }
              }}
            >
              <DialogContent className="max-h-[80vh]" aria-describedby={undefined}>
                <DialogHeader>
                  <DialogTitle>{dispatchTarget.taskTitle}</DialogTitle>
                </DialogHeader>
                <div className="min-h-0 overflow-y-auto scrollbar-sleek">
                  <LocalDispatchCard
                    dispatch={dispatchTarget}
                    store={store}
                    state={state}
                    readOnly={readOnly}
                  />
                </div>
              </DialogContent>
            </Dialog>
          )}
          {workspaceAgent &&
            state.session.kind === 'ready' &&
            state.session.value.kind === 'signed-in' && (
              <div className="mx-auto flex w-full max-w-4xl justify-end px-2 pt-1">
                <PersonalConnectors
                  key={state.session.value.subject + state.conversationId}
                  subject={state.session.value.subject}
                  conversationId={state.conversationId}
                  request={store.userRequests.personalConnector}
                  officeRequest={store.userRequests.officeConnector}
                />
              </div>
            )}
          <div
            ref={transcript}
            className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek [overflow-anchor:none]"
            tabIndex={0}
            onScroll={(event) => onScroll(event.currentTarget)}
            onWheel={(event) => {
              if (event.deltaY < 0) {
                loadEarlierNearTop(event.currentTarget)
              }
            }}
            onKeyDown={(event) => {
              if (
                event.target === event.currentTarget &&
                ['ArrowUp', 'PageUp', 'Home'].includes(event.key)
              ) {
                loadEarlierNearTop(event.currentTarget)
              }
            }}
          >
            <div className="mx-auto w-full max-w-4xl px-2 pt-4 pb-6 sm:px-6">
              <AssistantResource
                resource={state.messages}
                retry={() => {
                  void store.loadMessages()
                }}
              >
                {(page) => (
                  <>
                    {state.messageHistory === 'legacy' && page.nextCursor && (
                      <p role="status" className="mb-6 text-sm text-muted-foreground">
                        {t(
                          'projectAssistant.legacyMessages',
                          'This server loads messages from the beginning. Load later messages to reach the latest turn and its controls.'
                        )}
                      </p>
                    )}
                    <div
                      className="space-y-6 sm:space-y-8"
                      role="log"
                      aria-label={t('projectAssistant.messages', 'Messages')}
                      aria-live="off"
                    >
                      {page.items.map((message) => {
                        const fromUser = message.author.kind === 'user'
                        const otherAuthor =
                          message.author.kind === 'user' &&
                          state.session.kind === 'ready' &&
                          state.session.value.kind === 'signed-in' &&
                          message.author.subject !== state.session.value.subject
                            ? actorLabel(message.author.subject, state)
                            : null
                        return (
                          <article
                            key={message.id}
                            id={`assistant-message-${message.id}`}
                            className={cn(
                              'flex flex-col items-start gap-1.5',
                              fromUser && 'items-end'
                            )}
                          >
                            <div className="sr-only">
                              <span>
                                {fromUser
                                  ? (otherAuthor ?? t('projectAssistant.you', 'You'))
                                  : workspaceAgent
                                    ? t('projectAssistant.workspaceAgent', 'Cloud agent')
                                    : t('projectAssistant.assistant', 'Assistant')}
                              </span>
                              <time dateTime={message.createdAt}>
                                {new Date(message.createdAt).toLocaleString(intlLocale)}
                              </time>
                            </div>
                            {otherAuthor && (
                              <span aria-hidden="true" className="text-xs text-muted-foreground">
                                {otherAuthor}
                              </span>
                            )}
                            {fromUser ? (
                              <>
                                {message.images && message.images.length > 0 && (
                                  <AssistantMessageImages store={store} images={message.images} />
                                )}
                                {message.text.length > 0 && (
                                  <p className="min-w-0 max-w-[85%] rounded-3xl bg-primary px-5 py-3 text-sm break-words whitespace-pre-wrap text-primary-foreground">
                                    {message.text}
                                  </p>
                                )}
                              </>
                            ) : (
                              <div className="w-full min-w-0 break-words">
                                <AssistantResponse
                                  text={message.text}
                                  parts={message.parts}
                                  store={store}
                                  state={state}
                                  readOnly={readOnly}
                                />
                              </div>
                            )}
                          </article>
                        )
                      })}
                    </div>
                    {state.localDispatches.kind === 'ready' &&
                      (() => {
                        const inlineIds = new Set<string>()
                        for (const msg of page.items) {
                          for (const part of msg.parts ?? []) {
                            if (part.kind === 'tool' && part.localDispatch?.dispatchId) {
                              inlineIds.add(part.localDispatch.dispatchId)
                            }
                          }
                        }
                        for (const part of state.turn?.parts ?? []) {
                          if (part.kind === 'tool' && part.localDispatch?.dispatchId) {
                            inlineIds.add(part.localDispatch.dispatchId)
                          }
                        }
                        const standalone = state.localDispatches.value.items.filter(
                          (item) => !inlineIds.has(item.id)
                        )
                        if (standalone.length === 0) {
                          return null
                        }
                        return (
                          <div className="mt-6 space-y-3">
                            {standalone.map((dispatch) => (
                              <LocalDispatchCard
                                key={dispatch.id}
                                dispatch={dispatch}
                                store={store}
                                state={state}
                                readOnly={readOnly}
                              />
                            ))}
                          </div>
                        )
                      })()}
                    {state.messageHistory === 'legacy' && page.nextCursor && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="mt-6"
                        onClick={() => {
                          void store.loadMessages(true)
                        }}
                      >
                        {t('projectAssistant.moreMessages', 'Load later messages')}
                      </Button>
                    )}
                  </>
                )}
              </AssistantResource>
              {state.turn && (
                <AssistantTurn
                  store={store}
                  state={state}
                  view={state.turn}
                  busy={busy}
                  readOnly={readOnly}
                />
              )}
            </div>
          </div>
          <AssistantUserRequest store={store} state={state} />
          {canManageRepositories && (
            <ConversationRepositoryCandidatesBar store={store} state={state} />
          )}
          {state.messages.kind !== 'error' &&
            (room ||
              state.conversations.kind !== 'ready' ||
              state.conversations.value.nextCursor) && (
              <AssistantComposer
                key={state.messages.kind === 'ready' ? state.conversationId : 'loading'}
                store={store}
                state={state}
                readOnly={readOnly || state.messages.kind !== 'ready'}
                sharedRoom={room !== undefined && !workspaceAgent}
                mode={mode}
                setMode={setMode}
              />
            )}
        </>
      )}
    </section>
  )
}
