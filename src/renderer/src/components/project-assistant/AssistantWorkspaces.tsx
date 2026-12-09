import { CheckoutDefaultsEditor } from './ExecutionCheckoutFields'
import { ChevronDown, KeyRound, Plus } from 'lucide-react'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { useId, useRef, useState } from 'react'
import type { Project, ProjectMemberRole } from '@orca-cloud/project-assistant-contract'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { AcceptInvitationDialog } from './AcceptInvitationDialog'
import { AssistantRooms } from './AssistantRooms'
import { useTranslate } from '@/i18n/use-translate'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantEmpty, AssistantResource } from './AssistantFeedback'
import { projectRoleLabel } from './project-member-roles'

export function AssistantWorkspaces({
  store,
  state
}: {
  store: ProjectAssistantStore
  state: AssistantState
}) {
  const t = useTranslate()
  const id = useId()
  const [creating, setCreating] = useState<'workspace' | 'room' | null>(null)
  const [joining, setJoining] = useState(false)
  const [roomProjectId, setRoomProjectId] = useState(state.projectId)
  if (roomProjectId !== state.projectId) {
    setRoomProjectId(state.projectId)
    if (creating === 'room') {
      setCreating(null)
    }
  }
  const [name, setName] = useState('')
  const newWorkspace = useRef<HTMLButtonElement>(null)
  const newRoom = useRef<HTMLButtonElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const busy = state.pending !== null
  const selected = state.selectedProject
  const newRoomLabel = t('projectAssistant.newRoom', 'New room')
  const newWorkspaceLabel = t('projectAssistant.newWorkspace', 'New workspace')
  const joinLabel = t('projectAssistant.joinWithInvitation', 'Join with invitation')
  const beginCreating = (kind: 'workspace' | 'room') => {
    setName('')
    setCreating(kind)
  }
  const closeForm = () => {
    setCreating(null)
    const trigger = creating === 'room' ? newRoom : newWorkspace
    trigger.current?.focus()
  }
  return (
    <aside
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto scrollbar-sleek p-3"
      aria-label={t('projectAssistant.title', 'Jiesheng')}
    >
      <div className="flex items-center gap-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="min-w-0 flex-1 justify-between"
              aria-label={t('projectAssistant.switchWorkspace', 'Switch workspace')}
              aria-describedby={`${id}-workspace`}
            >
              <span id={`${id}-workspace`} className="truncate">
                {selected?.name ?? t('projectAssistant.selectWorkspace', 'Select workspace')}
              </span>
              <ChevronDown className="size-4 text-muted-foreground" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="max-w-(--radix-dropdown-menu-content-available-width)"
            onCloseAutoFocus={(event) => {
              if (creating === 'workspace') {
                event.preventDefault()
                nameInput.current?.focus()
              }
            }}
          >
            <DropdownMenuItem disabled={busy} onSelect={() => beginCreating('workspace')}>
              <Plus />
              {newWorkspaceLabel}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={busy}
              onSelect={() => {
                store.clearError()
                setJoining(true)
              }}
            >
              <KeyRound />
              {joinLabel}
            </DropdownMenuItem>
            {state.projects.kind === 'ready' && state.projects.value.items.length > 0 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuRadioGroup
                  value={state.projectId ?? ''}
                  onValueChange={(value) => {
                    const projects = state.projects
                    if (projects.kind === 'ready') {
                      const project = projects.value.items.find((item) => item.id === value)
                      if (project && project.id !== state.projectId) {
                        setCreating(null)
                        void store.selectProject(project.id)
                      }
                    }
                  }}
                >
                  {state.projects.value.items.map((project) => (
                    <DropdownMenuRadioItem key={project.id} value={project.id}>
                      <span className="truncate">{project.name}</span>
                      {project.status === 'archived' && (
                        <span className="text-muted-foreground">
                          {t('projectAssistant.archived', 'Archived')}
                        </span>
                      )}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
                {state.projects.value.nextCursor && (
                  <DropdownMenuItem
                    onSelect={() => {
                      void store.loadProjects(true)
                    }}
                  >
                    {t('projectAssistant.loadMore', 'Load more')}
                  </DropdownMenuItem>
                )}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              ref={newWorkspace}
              variant="ghost"
              size="icon-sm"
              disabled={busy}
              aria-label={newWorkspaceLabel}
              aria-expanded={creating === 'workspace'}
              onClick={() => (creating === 'workspace' ? closeForm() : beginCreating('workspace'))}
            >
              <Plus />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {newWorkspaceLabel}
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={busy}
              aria-label={joinLabel}
              onClick={() => {
                store.clearError()
                setJoining(true)
              }}
            >
              <KeyRound />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {joinLabel}
          </TooltipContent>
        </Tooltip>
      </div>
      {creating && (
        <form
          key={creating}
          className="space-y-3"
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !event.nativeEvent.isComposing && !busy) {
              event.stopPropagation()
              closeForm()
            }
          }}
          onSubmit={async (event) => {
            event.preventDefault()
            const created = await (creating === 'workspace'
              ? store.createWorkspace(name)
              : store.createConversation(name))
            if (created) {
              closeForm()
            }
          }}
        >
          <div className="space-y-2">
            <Label htmlFor={`${id}-name`}>
              {creating === 'workspace'
                ? t('projectAssistant.workspaceName', 'Workspace name')
                : t('projectAssistant.roomName', 'Room name')}
            </Label>
            <Input
              ref={nameInput}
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
              {t('projectAssistant.create', 'Create')}
            </Button>
            <Button variant="ghost" type="button" disabled={busy} onClick={closeForm}>
              {t('projectAssistant.cancel', 'Cancel')}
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
        {(page) =>
          page.items.length === 0 &&
          !creating && (
            <div className="space-y-2">
              <AssistantEmpty>
                {t('projectAssistant.noWorkspaces', 'Create a workspace to start a conversation.')}
              </AssistantEmpty>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => {
                  store.clearError()
                  setJoining(true)
                }}
              >
                {joinLabel}
              </Button>
            </div>
          )
        }
      </AssistantResource>
      {selected && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              {t('projectAssistant.conversations', 'Conversations')}
            </span>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  ref={newRoom}
                  variant="ghost"
                  size="icon-sm"
                  disabled={busy || selected.status === 'archived'}
                  aria-label={newRoomLabel}
                  aria-expanded={creating === 'room'}
                  onClick={() => (creating === 'room' ? closeForm() : beginCreating('room'))}
                >
                  <Plus />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {newRoomLabel}
              </TooltipContent>
            </Tooltip>
          </div>
          <AssistantRooms store={store} state={state} />
        </div>
      )}
      <AcceptInvitationDialog
        open={joining}
        onOpenChange={setJoining}
        store={store}
        state={state}
      />
    </aside>
  )
}
export function AssistantWorkspaceHeader({
  project,
  store,
  owner = true,
  role,
  busy
}: {
  project: Project
  owner?: boolean
  role?: ProjectMemberRole | null
  store: ProjectAssistantStore
  busy: boolean
}) {
  const t = useTranslate()
  const id = useId()
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(project.name)
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-lg font-semibold">{project.name}</h2>
        {role && <Badge variant="compactOutline">{projectRoleLabel(t, role)}</Badge>}
        {owner && (
          <>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                setName(project.name)
                setEditing(!editing)
              }}
            >
              {t('projectAssistant.rename', 'Rename')}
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
                ? t('projectAssistant.archive', 'Archive workspace')
                : t('projectAssistant.restoreWorkspace', 'Restore workspace')}
            </Button>
          </>
        )}
      </div>
      {owner && project.checkout !== undefined && project.status === 'active' && (
        <CheckoutDefaultsEditor
          key={project.id + JSON.stringify(project.checkout)}
          candidates={project.repositories?.map((repositoryUrl) => ({ repositoryUrl }))}
          saved={project.checkout ?? null}
          effective={project.checkout ?? {}}
          title={t('projectAssistant.workspaceCheckout', 'Workspace repository and base branch')}
          busy={busy}
          save={(checkout) => store.updateProject(project, { kind: 'checkout', checkout })}
        />
      )}
      {project.description && (
        <p className="text-sm text-muted-foreground">{project.description}</p>
      )}
      {project.status === 'archived' && (
        <p role="status" className="text-sm text-muted-foreground">
          {t(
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
            <Label htmlFor={id}>{t('projectAssistant.workspaceName', 'Workspace name')}</Label>
            <Input
              id={id}
              required
              maxLength={200}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <Button type="submit" disabled={busy || !name.trim()}>
            {t('projectAssistant.save', 'Save')}
          </Button>
          <Button variant="ghost" type="button" onClick={() => setEditing(false)}>
            {t('projectAssistant.cancel', 'Cancel')}
          </Button>
        </form>
      )}
    </div>
  )
}
