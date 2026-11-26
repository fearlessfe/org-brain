import { Bot, Hash, Pin } from 'lucide-react'
import { isWorkspaceAgentConversation } from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantResource } from './AssistantFeedback'

export function AssistantRooms({
  store,
  state
}: {
  store: ProjectAssistantStore
  state: AssistantState
}) {
  return (
    <AssistantResource
      resource={state.conversations}
      retry={() => {
        void store.loadConversations()
      }}
    >
      {(page) => {
        const agent = page.items.find(isWorkspaceAgentConversation)
        const rooms = page.items.filter((room) => !isWorkspaceAgentConversation(room))
        const general = rooms.find((room) => room.title === 'General')
        const ordered = [
          ...(agent ? [agent] : []),
          ...(general ? [general] : []),
          ...rooms.filter((room) => room.id !== general?.id)
        ]
        return (
          <>
            <nav
              className="space-y-1"
              aria-label={translate('projectAssistant.conversations', 'Conversations')}
            >
              {ordered.map((room) => {
                const isAgent = room.id === agent?.id
                const Icon = isAgent ? Bot : Hash
                return (
                  <button
                    key={room.id}
                    type="button"
                    aria-description={
                      room.id === general?.id
                        ? translate('projectAssistant.pinned', 'Pinned')
                        : undefined
                    }
                    aria-current={state.conversationId === room.id ? 'page' : undefined}
                    className={cn(
                      'flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-2 text-sm text-worktree-sidebar-foreground hover:bg-worktree-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring',
                      state.conversationId === room.id &&
                        'bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground'
                    )}
                    onClick={() => {
                      void store.selectConversation(room.id)
                    }}
                  >
                    <Icon className="size-4 shrink-0" />
                    <span className="truncate">
                      {isAgent
                        ? translate('projectAssistant.workspaceAgent', 'Cloud agent')
                        : room.title}
                    </span>
                    {room.id === general?.id && (
                      <Pin
                        className="ml-auto size-3 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    )}
                  </button>
                )
              })}
            </nav>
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
        )
      }}
    </AssistantResource>
  )
}
