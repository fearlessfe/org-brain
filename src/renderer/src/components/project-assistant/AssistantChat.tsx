import { isWorkspaceAgentConversation, type TurnMode } from '@orca-cloud/project-assistant-contract'
import { useEffect, useRef } from 'react'
import { Bot } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantEmpty, AssistantResource } from './AssistantFeedback'
import { AssistantMarkdown } from './AssistantMarkdown'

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
  }, [latestMessage, state.turn])
  return (
    <section
      className="flex min-h-0 flex-1 flex-col"
      aria-label={translate('projectAssistant.conversation', 'Conversation')}
    >
      {!state.conversationId ? (
        <AssistantEmpty>
          {translate(
            'projectAssistant.startConversation',
            'Choose or create a conversation. Saved context carries across conversations in this workspace.'
          )}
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
            <div className="mx-auto flex min-h-full w-full max-w-4xl flex-col px-2 pb-8 sm:px-6">
              {room && (
                <div className="flex flex-col items-center gap-2 py-8 sm:py-10">
                  <div className="flex size-12 items-center justify-center rounded-full bg-muted text-foreground">
                    <Bot className="size-6" />
                  </div>
                  <h3 className="text-sm font-semibold">
                    {workspaceAgent
                      ? translate('projectAssistant.workspaceAgent', 'Cloud agent')
                      : `# ${room.title}`}
                  </h3>
                </div>
              )}
              <AssistantResource
                resource={state.messages}
                retry={() => {
                  void store.loadMessages()
                }}
              >
                {(page) => (
                  <>
                    {state.messageHistory === 'legacy' && page.nextCursor && (
                      <p role="status" className="text-sm text-muted-foreground">
                        {translate(
                          'projectAssistant.legacyMessages',
                          'This server loads messages from the beginning. Load later messages to reach the latest turn and its controls.'
                        )}
                      </p>
                    )}
                    {page.items[0] && (
                      <time
                        className="mb-6 text-center text-xs text-muted-foreground"
                        dateTime={page.items[0].createdAt}
                      >
                        {new Date(page.items[0].createdAt).toLocaleString(undefined, {
                          month: 'short',
                          day: 'numeric',
                          hour: 'numeric',
                          minute: '2-digit'
                        })}
                      </time>
                    )}
                    <div
                      className="space-y-5"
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
                              <p className="min-w-0 max-w-[85%] rounded-3xl bg-conversation-accent px-5 py-3 text-sm break-words whitespace-pre-wrap text-conversation-accent-foreground">
                                {message.text}
                              </p>
                            ) : (
                              <div className="min-w-0 max-w-[90%] rounded-3xl bg-muted px-5 py-3 break-words">
                                <AssistantMarkdown text={message.text} />
                              </div>
                            )}
                          </article>
                        )
                      })}
                    </div>
                    {page.items.length === 0 && (
                      <div className="flex flex-1 items-center pb-8">
                        <div className="max-w-lg rounded-3xl bg-muted px-5 py-3 text-sm">
                          {translate(
                            'projectAssistant.noMessages',
                            'Start with what you want to achieve and any constraints.'
                          )}
                        </div>
                      </div>
                    )}
                    {page.nextCursor && (
                      <Button
                        variant="outline"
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

import { AssistantComposer } from './AssistantComposer'
import { AssistantTurn } from './AssistantTurn'
