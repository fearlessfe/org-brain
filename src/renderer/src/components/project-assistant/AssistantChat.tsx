import { isWorkspaceAgentConversation, type TurnMode } from '@orca-cloud/project-assistant-contract'
import { useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantComposer } from './AssistantComposer'
import { AssistantEmpty, AssistantResource } from './AssistantFeedback'
import { AssistantResponse } from './AssistantResponse'
import { AssistantTurn } from './AssistantTurn'
import { AssistantUserRequest } from './AssistantUserRequest'

export function AssistantChat({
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
  const room =
    state.conversations.kind === 'ready'
      ? state.conversations.value.items.find((item) => item.id === state.conversationId)
      : undefined
  const busy = state.pending !== null
  const workspaceAgent = room !== undefined && isWorkspaceAgentConversation(room)
  const transcript = useRef<HTMLDivElement>(null)
  const followLatest = useRef(true)
  const latestMessage =
    state.messages.kind === 'ready' ? state.messages.value.items.at(-1)?.id : null
  useEffect(() => {
    followLatest.current = true
  }, [state.conversationId])
  useEffect(() => {
    if (followLatest.current && transcript.current) {
      transcript.current.scrollTop = transcript.current.scrollHeight
    }
  }, [state.conversationId, latestMessage, state.turn])
  return (
    <section
      className="flex min-h-0 flex-1 flex-col"
      aria-label={translate('projectAssistant.conversation', 'Conversation')}
    >
      {!state.conversationId ? (
        <AssistantEmpty>
          {translate('projectAssistant.startConversation', 'Choose or create a room.')}
        </AssistantEmpty>
      ) : (
        <>
          <div
            ref={transcript}
            className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek"
            onScroll={(event) => {
              const node = event.currentTarget
              followLatest.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80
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
                        {translate(
                          'projectAssistant.legacyMessages',
                          'This server loads messages from the beginning. Load later messages to reach the latest turn and its controls.'
                        )}
                      </p>
                    )}
                    <div
                      className="space-y-6 sm:space-y-8"
                      role="log"
                      aria-label={translate('projectAssistant.messages', 'Messages')}
                      aria-live="off"
                    >
                      {page.items.map((message) => {
                        const fromUser = message.author.kind === 'user'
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
                                  ? translate('projectAssistant.you', 'You')
                                  : workspaceAgent
                                    ? translate('projectAssistant.workspaceAgent', 'Cloud agent')
                                    : translate('projectAssistant.assistant', 'Assistant')}
                              </span>
                              <time dateTime={message.createdAt}>
                                {new Date(message.createdAt).toLocaleString()}
                              </time>
                            </div>
                            {fromUser ? (
                              <p className="min-w-0 max-w-[85%] rounded-3xl bg-primary px-5 py-3 text-sm break-words whitespace-pre-wrap text-primary-foreground">
                                {message.text}
                              </p>
                            ) : (
                              <div className="w-full min-w-0 break-words">
                                <AssistantResponse text={message.text} parts={message.parts} />
                              </div>
                            )}
                          </article>
                        )
                      })}
                    </div>
                    {page.nextCursor && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="mt-6"
                        onClick={() => {
                          void store.loadMessages(true)
                        }}
                      >
                        {state.messageHistory === 'latest'
                          ? translate('projectAssistant.earlierMessages', 'Load earlier messages')
                          : translate('projectAssistant.moreMessages', 'Load later messages')}
                      </Button>
                    )}
                  </>
                )}
              </AssistantResource>
              {state.turn && (
                <AssistantTurn store={store} view={state.turn} busy={busy} readOnly={readOnly} />
              )}
            </div>
          </div>
          <AssistantUserRequest store={store} state={state} />
          <AssistantComposer
            key={state.conversationId}
            store={store}
            state={state}
            readOnly={readOnly}
            mode={mode}
            setMode={setMode}
          />
        </>
      )}
    </section>
  )
}
