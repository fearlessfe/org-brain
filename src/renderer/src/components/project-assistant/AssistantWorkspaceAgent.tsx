import { Bot } from 'lucide-react'
import type { Conversation } from '@orca-cloud/project-assistant-contract'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'

export function AssistantWorkspaceAgent({
  conversation,
  selected,
  store
}: {
  conversation: Conversation
  selected: boolean
  store: ProjectAssistantStore
}) {
  return (
    <nav aria-label={translate('projectAssistant.workspaceAgent', 'Cloud agent')}>
      <button
        type="button"
        aria-current={selected ? 'page' : undefined}
        data-current={selected}
        className={cn(
          'flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-2 text-sm text-worktree-sidebar-foreground hover:bg-worktree-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring',
          selected && 'bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground'
        )}
        onClick={() => {
          void store.selectConversation(conversation.id)
        }}
      >
        <Bot className="size-4 shrink-0" />
        <span className="truncate">
          {translate('projectAssistant.workspaceAgent', 'Cloud agent')}
        </span>
      </button>
    </nav>
  )
}
