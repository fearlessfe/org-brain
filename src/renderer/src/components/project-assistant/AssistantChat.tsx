import { isWorkspaceAgentConversation, type TurnMode } from '@orca-cloud/project-assistant-contract'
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
  return (
    <section
      className="space-y-4"
      aria-label={translate('projectAssistant.conversation', 'Conversation')}
    >
      {room && (
        <div className="flex items-center gap-2">
          {workspaceAgent && <Bot className="size-4 text-muted-foreground" />}
          <h3 className="text-sm font-semibold">
            {workspaceAgent
              ? translate('projectAssistant.workspaceAgent', 'Cloud agent')
              : `# ${room.title}`}
          </h3>
        </div>
      )}
      {workspaceAgent && (
        <p className="max-w-2xl text-sm text-muted-foreground">
          {translate(
            'projectAssistant.workspaceAgentDescription',
            'Chat directly with your cloud agent. Completed discussions become project context for this workspace and can inform its other conversations.'
          )}
        </p>
      )}
      {!state.conversationId ? (
        <AssistantEmpty>
          {translate(
            'projectAssistant.startConversation',
            'Choose or create a conversation. Saved context carries across conversations in this workspace.'
          )}
        </AssistantEmpty>
      ) : (
        <>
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
                          'space-y-2',
                          workspaceAgent && 'flex flex-col',
                          workspaceAgent && fromUser && 'items-end'
                        )}
                      >
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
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
                          <p
                            className={cn(
                              'whitespace-pre-wrap text-sm',
                              workspaceAgent &&
                                'max-w-2xl rounded-xl bg-primary px-4 py-2.5 text-primary-foreground'
                            )}
                          >
                            {message.text}
                          </p>
                        ) : workspaceAgent ? (
                          <div className="max-w-3xl rounded-xl bg-muted px-4 py-3">
                            <AssistantMarkdown text={message.text} />
                          </div>
                        ) : (
                          <AssistantMarkdown text={message.text} />
                        )}
                      </article>
                    )
                  })}
                </div>
                {page.items.length === 0 && (
                  <AssistantEmpty>
                    {translate(
                      'projectAssistant.noMessages',
                      'Start with what you want to achieve and any constraints.'
                    )}
                  </AssistantEmpty>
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
