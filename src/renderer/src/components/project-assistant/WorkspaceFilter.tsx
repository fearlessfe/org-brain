import type { ProjectId } from '@orca-cloud/project-assistant-contract'
import { useTranslate } from '@/i18n/use-translate'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'

type Props = {
  store: ProjectAssistantStore
  state: AssistantState
  projectId?: ProjectId
  disabled?: boolean
  onChange: (id: ProjectId | undefined) => void
}

export function WorkspaceFilter({ store, state, projectId, disabled, onChange }: Props) {
  const t = useTranslate()
  const projects =
    state.projects.kind === 'ready'
      ? state.projects.value.items.filter((project) => project.status === 'active')
      : []
  const selected = projects.find((project) => project.id === projectId)
  const allProjects = t('projectAssistant.workAll', 'All workspaces')
  return (
    <Select
      disabled={disabled}
      value={projectId ?? 'all'}
      onValueChange={(value) => {
        if (value === 'more') {
          void store.loadProjects(true)
          return
        }
        onChange(projects.find((project) => project.id === value)?.id)
      }}
    >
      <SelectTrigger
        aria-label={t('projectAssistant.workFilter', 'Filter by workspace')}
        className="max-w-52"
      >
        <SelectValue>
          {selected?.name ??
            (projectId ? t('projectAssistant.selectWorkspace', 'Select workspace') : allProjects)}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{allProjects}</SelectItem>
        {projects.map((project) => (
          <SelectItem key={project.id} value={project.id}>
            {project.name}
          </SelectItem>
        ))}
        {state.projects.kind === 'ready' && state.projects.value.nextCursor && (
          <SelectItem value="more">{t('projectAssistant.loadMore', 'Load more')}</SelectItem>
        )}
      </SelectContent>
    </Select>
  )
}
