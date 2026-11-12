import { useId, useState } from 'react'
import type { TurnMode } from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { translate } from '@/i18n/i18n'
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
  const id = useId()
  const [title, setTitle] = useState('')
  const [creating, setCreating] = useState(false)
  const busy = state.pending !== null
  return (
    <section
      className="space-y-4"
      aria-label={translate('projectAssistant.conversation', 'Conversation')}
    >
      <div className="flex flex-wrap items-center gap-2">
        <AssistantResource
          resource={state.conversations}
          retry={() => {
            void store.loadConversations()
          }}
        >
          {(page) => (
            <>
              <Select
                value={state.conversationId ?? ''}
                onValueChange={(value) => {
                  const conversation = page.items.find((item) => item.id === value)
                  if (conversation) {
                    void store.selectConversation(conversation.id)
                  }
                }}
              >
                <SelectTrigger
                  aria-label={translate(
                    'projectAssistant.chooseConversation',
                    'Choose conversation'
                  )}
                >
                  <SelectValue
                    placeholder={translate(
                      'projectAssistant.chooseConversation',
                      'Choose conversation'
                    )}
                  />
                </SelectTrigger>
                <SelectContent>
                  {page.items.map((conversation) => (
                    <SelectItem key={conversation.id} value={conversation.id}>
                      {conversation.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {page.nextCursor && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    void store.loadConversations(true)
                  }}
                >
                  {translate('projectAssistant.moreConversations', 'More conversations')}
                </Button>
              )}
            </>
          )}
        </AssistantResource>
        <Button
          variant="outline"
          size="sm"
          disabled={busy || readOnly}
          onClick={() => setCreating(!creating)}
        >
          {translate('projectAssistant.newConversation', 'New conversation')}
        </Button>
      </div>
      {creating && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={async (event) => {
            event.preventDefault()
            if (await store.createConversation(title)) {
              setTitle('')
              setCreating(false)
            }
          }}
        >
          <div className="space-y-2">
            <Label htmlFor={id}>
              {translate('projectAssistant.conversationTitle', 'Conversation title')}
            </Label>
            <Input
              id={id}
              required
              maxLength={200}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>
          <Button disabled={busy || !title.trim()} type="submit">
            {translate('projectAssistant.create', 'Create')}
          </Button>
        </form>
      )}
      {!state.conversationId ? (
        <AssistantEmpty>
          {translate(
            'projectAssistant.startConversation',
            'Choose or create a conversation. Saved context carries across conversations in this project.'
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
                  {page.items.map((message) => (
                    <article
                      key={message.id}
                      id={`assistant-message-${message.id}`}
                      className="space-y-2"
                    >
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <span>
                          {message.author.kind === 'user'
                            ? translate('projectAssistant.you', 'You')
                            : translate('projectAssistant.assistant', 'Assistant')}
                        </span>
                        <time dateTime={message.createdAt}>
                          {new Date(message.createdAt).toLocaleString()}
                        </time>
                      </div>
                      {message.author.kind === 'user' ? (
                        <p className="whitespace-pre-wrap text-sm">{message.text}</p>
                      ) : (
                        <AssistantMarkdown text={message.text} />
                      )}
                    </article>
                  ))}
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
