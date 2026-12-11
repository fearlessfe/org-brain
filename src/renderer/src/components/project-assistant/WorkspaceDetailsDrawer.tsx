import { useEffect, useId, useState } from 'react'
import { FolderGit2, GitBranch } from 'lucide-react'
import {
  deriveRepositoryName,
  type Project,
  type ProjectMemberRole,
  type WorkspaceRepositoryItem
} from '@orca-cloud/project-assistant-contract'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle
} from '@/components/ui/sheet'
import { useTranslate } from '@/i18n/use-translate'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantError } from './AssistantFeedback'
import { HostPairing } from './PlanExecution'
import { WorkspaceMembershipSection } from './ProjectMembersPanel'
import { RoomAccessPanel } from './RoomAccessPanel'
import { projectRoleLabel } from './project-member-roles'
import { repositoryRoleLabel } from './WorkspaceRepositoryControls'

type DrawerRepoSummary = {
  key: string
  name: string
  roleHint?: WorkspaceRepositoryItem['roleHint']
  defaultBranch?: string
}

function buildFallbackSummaries(urls: readonly string[] | undefined): DrawerRepoSummary[] {
  return (urls ?? []).map((url) => ({
    key: url,
    name: deriveRepositoryName(url)
  }))
}

function WorkspaceRepositoriesOverview({
  project,
  store,
  canEdit,
  onManageRepositories
}: {
  project: Project
  store: ProjectAssistantStore
  canEdit: boolean
  onManageRepositories: () => void
}) {
  const t = useTranslate()
  const [structured, setStructured] = useState<{
    projectId: string
    revision: number
    items: readonly WorkspaceRepositoryItem[]
  } | null>(null)

  useEffect(() => {
    let active = true
    void store.listProjectRepositories(project.id).then((result) => {
      if (active && result.kind === 'ok') {
        setStructured({
          projectId: project.id,
          revision: project.revision,
          items: result.value.items
        })
      }
    })
    return () => {
      active = false
    }
  }, [project.id, project.revision, store])

  const summaries: DrawerRepoSummary[] =
    structured && structured.projectId === project.id
      ? structured.items.map((item) => ({
          key: item.repositoryId,
          name: item.name,
          roleHint: item.roleHint,
          defaultBranch: item.defaultBranch
        }))
      : buildFallbackSummaries(project.repositories)

  return (
    <section className="space-y-2.5 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <h3 className="text-sm font-medium">
            {t('projectAssistant.sharedRepositories', 'Workspace repositories')}
          </h3>
          <Badge variant="compactMuted">{summaries.length}</Badge>
        </div>
        <Button type="button" variant="outline" size="xs" onClick={onManageRepositories}>
          {summaries.length === 0 && canEdit
            ? t('projectAssistant.addRepository', 'Add repository')
            : t('projectAssistant.manageRepositories', 'Manage repositories')}
        </Button>
      </div>
      {summaries.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t('projectAssistant.noRepositories', 'No repositories linked to this workspace.')}
        </p>
      ) : (
        <ul className="divide-y divide-border/70">
          {summaries.map((repo) => (
            <li key={repo.key} className="flex flex-wrap items-center gap-1.5 py-1.5 text-xs">
              <FolderGit2 className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate font-medium text-foreground">{repo.name}</span>
              {repo.roleHint && (
                <Badge variant="compactMuted">{repositoryRoleLabel(t, repo.roleHint)}</Badge>
              )}
              {repo.defaultBranch && (
                <Badge variant="compactSubtle">
                  <GitBranch className="size-3" />
                  <span className="font-mono">{repo.defaultBranch}</span>
                </Badge>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export function WorkspaceDetailsDrawer({
  open,
  onOpenChange,
  project,
  role,
  owner,
  canManageMembers,
  readOnly,
  store,
  state
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  project: Project
  role: ProjectMemberRole | null
  owner: boolean
  canManageMembers: boolean
  readOnly: boolean
  store: ProjectAssistantStore
  state: AssistantState
}) {
  const t = useTranslate()
  const renameId = useId()
  const [editingName, setEditingName] = useState(false)
  const [name, setName] = useState(project.name)
  const busy = state.pending !== null

  return (
    <Sheet
      open={open}
      modal={false}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          setEditingName(false)
        }
        onOpenChange(nextOpen)
      }}
    >
      <SheetContent
        side="right"
        surface="solid"
        className="w-full overflow-hidden sm:max-w-[440px]"
        onInteractOutside={(event) => {
          if (
            event.target instanceof Element &&
            event.target.closest('[data-workspace-details-trigger]')
          ) {
            event.preventDefault()
          }
        }}
      >
        <div className="border-b border-border pr-8">
          <SheetHeader>
            <div className="flex flex-wrap items-center gap-2">
              <SheetTitle className="mr-auto">{project.name}</SheetTitle>
              {role && <Badge variant="compactOutline">{projectRoleLabel(t, role)}</Badge>}
            </div>
            <SheetDescription>
              {project.description ||
                t(
                  'projectAssistant.workspaceDetailsDescription',
                  'Manage repositories, execution hosts, and member access for this workspace.'
                )}
            </SheetDescription>
            {owner && (
              <div className="flex flex-wrap items-center gap-2 pt-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setName(project.name)
                    setEditingName(!editingName)
                  }}
                >
                  {t('projectAssistant.rename', 'Rename')}
                </Button>
                <Button
                  type="button"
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
              </div>
            )}
            {editingName && owner && (
              <form
                className="flex flex-wrap items-end gap-2 pt-1.5"
                onSubmit={async (event) => {
                  event.preventDefault()
                  if (await store.updateProject(project, { kind: 'rename', name })) {
                    setEditingName(false)
                  }
                }}
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <Label htmlFor={renameId}>
                    {t('projectAssistant.workspaceName', 'Workspace name')}
                  </Label>
                  <Input
                    id={renameId}
                    required
                    maxLength={200}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                  />
                </div>
                <Button type="submit" size="sm" disabled={busy || !name.trim()}>
                  {t('projectAssistant.save', 'Save')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setEditingName(false)}
                >
                  {t('projectAssistant.cancel', 'Cancel')}
                </Button>
              </form>
            )}
          </SheetHeader>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto scrollbar-sleek p-4">
          {project.status === 'archived' && (
            <p role="status" className="text-xs text-muted-foreground">
              {t(
                'projectAssistant.readOnly',
                'This workspace is archived. Restore it to make changes.'
              )}
            </p>
          )}

          {open && (
            <WorkspaceRepositoriesOverview
              project={project}
              store={store}
              canEdit={canManageMembers && !readOnly}
              onManageRepositories={() => {
                store.setActiveTab('repositories')
                onOpenChange(false)
              }}
            />
          )}

          <div className="divide-y divide-border/70">
            {!readOnly && (
              <div className="py-1">
                <HostPairing state={state} store={store} />
              </div>
            )}
            <div className="py-1">
              <WorkspaceMembershipSection state={state} store={store} readOnly={readOnly} />
            </div>
            {canManageMembers && state.conversationId && role && (
              <div className="py-1">
                <RoomAccessPanel
                  state={state}
                  store={store}
                  readOnly={readOnly}
                  viewerRole={role}
                />
              </div>
            )}
          </div>

          {state.subscriptionError && (
            <div className="space-y-2 rounded-lg border border-border p-3">
              {state.subscriptionError.code === 'unsupported-capability' ? (
                <p role="status" className="text-xs text-muted-foreground">
                  {t(
                    'projectAssistant.updatesUnavailable',
                    'Live updates are unavailable. Refresh to see changes made in another window.'
                  )}
                </p>
              ) : (
                <AssistantError error={state.subscriptionError} />
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  void store.loadProjects()
                  void store.refreshProject()
                  void store.watchProject()
                }}
              >
                {t('projectAssistant.refreshUpdates', 'Refresh and reconnect updates')}
              </Button>
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
