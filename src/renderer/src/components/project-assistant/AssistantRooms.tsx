import { useId, useState } from 'react'
import { Hash, Pin } from 'lucide-react'
import { isWorkspaceAgentConversation } from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantResource, AssistantEmpty } from './AssistantFeedback'
import { AssistantWorkspaceAgent } from './AssistantWorkspaceAgent'

export function AssistantRooms({
  store,
  state
}: {
  store: ProjectAssistantStore
  state: AssistantState
}) {
  const id = useId()
  const [title, setTitle] = useState('')
  const [creating, setCreating] = useState(false)
  const busy = state.pending !== null
  const readOnly = state.selectedProject?.status === 'archived'
  return (
    <section className="space-y-2" aria-label={translate('projectAssistant.rooms', 'Rooms')}>
      <AssistantResource
        resource={state.conversations}
        retry={() => {
          void store.loadConversations()
        }}
      >
        {(page) => (
          <>
            {page.items.filter(isWorkspaceAgentConversation).map((agent) => (
              <AssistantWorkspaceAgent
                key={agent.id}
                conversation={agent}
                selected={state.conversationId === agent.id}
                store={store}
              />
            ))}
            <h2 className="text-2xs font-semibold uppercase tracking-wide text-muted-foreground">
              {translate('projectAssistant.rooms', 'Rooms')}
            </h2>
            <nav className="space-y-1" aria-label={translate('projectAssistant.rooms', 'Rooms')}>
              {page.items
                .filter((room) => !isWorkspaceAgentConversation(room))
                .map((room) => (
                  <button
                    key={room.id}
                    type="button"
                    aria-current={state.conversationId === room.id ? 'page' : undefined}
                    data-current={state.conversationId === room.id}
                    className={cn(
                      'flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-2 text-sm text-worktree-sidebar-foreground hover:bg-worktree-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring',
                      state.conversationId === room.id &&
                        'bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground'
                    )}
                    onClick={() => {
                      void store.selectConversation(room.id)
                    }}
                  >
                    <Hash className="size-3.5 shrink-0" />
                    <span className="truncate">{room.title}</span>
                    {room.title === 'General' && (
                      <Pin
                        className="ml-auto size-3 shrink-0 text-muted-foreground"
                        aria-label={translate('projectAssistant.pinned', 'Pinned')}
                      />
                    )}
                  </button>
                ))}
            </nav>
            {page.items.every(isWorkspaceAgentConversation) && (
              <AssistantEmpty>
                {translate('projectAssistant.noRooms', 'No rooms yet.')}
              </AssistantEmpty>
            )}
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
      <div className="flex flex-wrap items-center gap-2">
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
    </section>
  )
}
