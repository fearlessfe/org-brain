import { Plus } from 'lucide-react'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { useId, useState } from 'react'
import type { Project } from '@orca-cloud/project-assistant-contract'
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
import { AssistantRooms } from './AssistantRooms'
import { translate } from '@/i18n/i18n'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantEmpty, AssistantResource } from './AssistantFeedback'

export function AssistantWorkspaces({
  store,
  state
}: {
  store: ProjectAssistantStore
  state: AssistantState
}) {
  const id = useId()
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const busy = state.pending !== null
  return (
    <aside
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto scrollbar-sleek p-3"
      aria-label={translate('projectAssistant.workspaces', 'Workspaces')}
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">
          {translate('projectAssistant.workspaces', 'Workspaces')}
        </h2>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={busy}
              aria-label={translate('projectAssistant.newWorkspace', 'New workspace')}
              onClick={() => setCreating(!creating)}
            >
              <Plus />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {translate('projectAssistant.newWorkspace', 'New workspace')}
          </TooltipContent>
        </Tooltip>
      </div>
      {creating && (
        <form
          className="space-y-3"
          onSubmit={async (event) => {
            event.preventDefault()
            if (await store.createWorkspace(name)) {
              setName('')
              setCreating(false)
            }
          }}
        >
          <div className="space-y-2">
            <Label htmlFor={`${id}-name`}>
              {translate('projectAssistant.workspaceName', 'Workspace name')}
            </Label>
            <Input
              id={`${id}-name`}
              value={name}
              required
              autoFocus
              maxLength={200}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="flex gap-2">
            <Button type="submit" disabled={busy || !name.trim()}>
              {translate('projectAssistant.create', 'Create')}
            </Button>
            <Button variant="ghost" type="button" onClick={() => setCreating(false)}>
              {translate('projectAssistant.cancel', 'Cancel')}
            </Button>
          </div>
        </form>
      )}
      <AssistantResource
        resource={state.projects}
        retry={() => {
          void store.loadProjects()
        }}
      >
        {(page) => (
          <>
            {page.items.length === 0 && (
              <AssistantEmpty>
                {translate(
                  'projectAssistant.noWorkspaces',
                  'Create a workspace to start a conversation.'
                )}
              </AssistantEmpty>
            )}
            {page.items.length > 0 && (
              <Select
                value={state.projectId ?? ''}
                onValueChange={(value) => {
                  const project = page.items.find((item) => item.id === value)
                  if (project) {
                    void store.selectProject(project.id)
                  }
                }}
              >
                <SelectTrigger
                  className="w-full"
                  aria-label={translate('projectAssistant.switchWorkspace', 'Switch workspace')}
                >
                  <SelectValue
                    placeholder={translate('projectAssistant.workspaces', 'Workspaces')}
                  />
                </SelectTrigger>
                <SelectContent>
                  {page.items.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.name}
                      {project.status === 'archived'
                        ? ` · ${translate('projectAssistant.archived', 'Archived')}`
                        : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {page.nextCursor && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  void store.loadProjects(true)
                }}
              >
                {translate('projectAssistant.loadMore', 'Load more')}
              </Button>
            )}
          </>
        )}
      </AssistantResource>
      {state.selectedProject && (
        <AssistantRooms key={state.projectId} store={store} state={state} />
      )}
    </aside>
  )
}
export function AssistantWorkspaceHeader({
  project,
  store,
  busy
}: {
  project: Project
  store: ProjectAssistantStore
  busy: boolean
}) {
  const id = useId()
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(project.name)
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-lg font-semibold">{project.name}</h2>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => {
            setName(project.name)
            setEditing(!editing)
          }}
        >
          {translate('projectAssistant.rename', 'Rename')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => {
            void store.updateProject(project, {
              kind: project.status === 'active' ? 'archive' : 'restore'
            })
          }}
        >
          {project.status === 'active'
            ? translate('projectAssistant.archive', 'Archive workspace')
            : translate('projectAssistant.restoreWorkspace', 'Restore workspace')}
        </Button>
      </div>
      {project.description && (
        <p className="text-sm text-muted-foreground">{project.description}</p>
      )}
      {project.status === 'archived' && (
        <p role="status" className="text-sm text-muted-foreground">
          {translate(
            'projectAssistant.readOnly',
            'This workspace is archived. Restore it to make changes.'
          )}
        </p>
      )}
      {editing && (
        <form
          className="flex items-end gap-2"
          onSubmit={async (event) => {
            event.preventDefault()
            if (await store.updateProject(project, { kind: 'rename', name })) {
              setEditing(false)
            }
          }}
        >
          <div className="space-y-2">
            <Label htmlFor={id}>
              {translate('projectAssistant.workspaceName', 'Workspace name')}
            </Label>
            <Input
              id={id}
              required
              maxLength={200}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <Button type="submit" disabled={busy || !name.trim()}>
            {translate('projectAssistant.save', 'Save')}
          </Button>
          <Button variant="ghost" type="button" onClick={() => setEditing(false)}>
            {translate('projectAssistant.cancel', 'Cancel')}
          </Button>
        </form>
      )}
    </div>
  )
}
