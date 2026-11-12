import { useId, useState } from 'react'
import type { Project } from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { translate } from '@/i18n/i18n'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantEmpty, AssistantResource } from './AssistantFeedback'

export function AssistantProjects({
  store,
  state
}: {
  store: ProjectAssistantStore
  state: AssistantState
}) {
  const id = useId()
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [filter, setFilter] = useState('')
  const busy = state.pending !== null
  return (
    <aside
      className="w-full shrink-0 space-y-4 border-b border-border p-4 lg:w-64 lg:border-r lg:border-b-0"
      aria-label={translate('projectAssistant.projects', 'Projects')}
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">
          {translate('projectAssistant.projects', 'Projects')}
        </h2>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => setCreating(!creating)}>
          {translate('projectAssistant.newProject', 'New project')}
        </Button>
      </div>
      {creating && (
        <form
          className="space-y-3"
          onSubmit={async (event) => {
            event.preventDefault()
            if (await store.createProject(name, description)) {
              setName('')
              setDescription('')
              setCreating(false)
            }
          }}
        >
          <div className="space-y-2">
            <Label htmlFor={`${id}-name`}>
              {translate('projectAssistant.projectName', 'Project name')}
            </Label>
            <Input
              id={`${id}-name`}
              value={name}
              required
              maxLength={200}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`${id}-description`}>
              {translate('projectAssistant.description', 'Description')}
            </Label>
            <Textarea
              id={`${id}-description`}
              value={description}
              maxLength={4000}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {translate('projectAssistant.noFolder', 'No folder or repository is needed.')}
          </p>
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
      <Input
        aria-label={translate('projectAssistant.searchProjects', 'Search projects')}
        placeholder={translate('projectAssistant.searchProjects', 'Search projects')}
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
      />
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
                  'projectAssistant.noProjects',
                  'Create a project to start a conversation.'
                )}
              </AssistantEmpty>
            )}
            <nav className="flex flex-col gap-1">
              {page.items
                .filter((project) =>
                  project.name.toLocaleLowerCase().includes(filter.toLocaleLowerCase())
                )
                .map((project) => (
                  <div key={project.id} className="flex items-center gap-2">
                    <Button
                      variant={state.projectId === project.id ? 'secondary' : 'ghost'}
                      size="sm"
                      className="w-full justify-start"
                      aria-pressed={state.projectId === project.id}
                      onClick={() => {
                        void store.selectProject(project.id)
                      }}
                    >
                      {project.name}
                    </Button>
                    {project.status === 'archived' && (
                      <Badge variant="outline">
                        {translate('projectAssistant.archived', 'Archived')}
                      </Badge>
                    )}
                  </div>
                ))}
            </nav>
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
    </aside>
  )
}
export function AssistantProjectHeader({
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
            ? translate('projectAssistant.archive', 'Archive project')
            : translate('projectAssistant.restoreProject', 'Restore project')}
        </Button>
      </div>
      {project.description && (
        <p className="text-sm text-muted-foreground">{project.description}</p>
      )}
      {project.status === 'archived' && (
        <p role="status" className="text-sm text-muted-foreground">
          {translate(
            'projectAssistant.readOnly',
            'This project is archived. Restore it to make changes.'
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
            <Label htmlFor={id}>{translate('projectAssistant.projectName', 'Project name')}</Label>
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
