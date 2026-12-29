import type { ProjectId } from '@orca-cloud/project-assistant-contract'
import { ChevronDown } from 'lucide-react'
import { useId } from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuItem
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'

type Props = {
  store: ProjectAssistantStore
  state: AssistantState
  projectId?: ProjectId
  disabled?: boolean
  onChange: (id: ProjectId | undefined) => void
}

export function WorkspaceFilter({ store, state, projectId, disabled, onChange }: Props) {
  const t = useTranslate()
  const labelId = useId()
  const projects =
    state.projects.kind === 'ready'
      ? state.projects.value.items.filter((project) => project.status === 'active')
      : []
  const selected = projects.find((project) => project.id === projectId)
  const allProjects = t('projectAssistant.workAll', 'All workspaces')
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          aria-label={t('projectAssistant.workFilter', 'Filter by workspace')}
          aria-describedby={labelId}
          className="min-w-0 max-w-52 justify-between"
        >
          <span id={labelId} className="truncate">
            {selected?.name ??
              (projectId ? t('projectAssistant.selectWorkspace', 'Select workspace') : allProjects)}
          </span>
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="max-w-(--radix-dropdown-menu-content-available-width)"
      >
        <DropdownMenuRadioGroup
          value={projectId ?? 'all'}
          onValueChange={(value) => {
            if (value !== (projectId ?? 'all')) {
              onChange(projects.find((project) => project.id === value)?.id)
            }
          }}
        >
          <DropdownMenuRadioItem value="all">{allProjects}</DropdownMenuRadioItem>
          {projects.map((project) => (
            <DropdownMenuRadioItem key={project.id} value={project.id}>
              <span className="truncate">{project.name}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {state.projects.kind === 'ready' && state.projects.value.nextCursor && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void store.loadProjects(true)}>
              {t('projectAssistant.loadMore', 'Load more')}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
