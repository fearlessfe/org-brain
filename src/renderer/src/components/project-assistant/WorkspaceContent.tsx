import { lazy, Suspense, useState, type ReactNode } from 'react'
import { Ellipsis } from 'lucide-react'
import type { TurnMode } from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useTranslate } from '@/i18n/use-translate'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import { AssistantChat } from './AssistantChat'
import { AssistantContext } from './AssistantContext'
import { AssistantProposals } from './AssistantProposals'
import { AssistantPlans } from './AssistantPlans'
import { AssistantError } from './AssistantFeedback'
import { ProjectFolderSettings } from './ProjectFolderSettings'
import { WorkspaceDetailsDrawer } from './WorkspaceDetailsDrawer'
import { canManageProjectMembers, resolveProjectRole } from './project-member-roles'

const WorkspaceRepositories = lazy(() => import('./WorkspaceRepositories'))

export function WorkspaceContent({
  store,
  state,
  account
}: {
  store: ProjectAssistantStore
  state: AssistantState
  account: ReactNode
}) {
  const t = useTranslate()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [composer, setComposer] = useState<{
    conversationId: typeof state.conversationId
    mode: TurnMode
  }>({
    conversationId: state.conversationId,
    mode: { kind: 'chat' }
  })
  if (composer.conversationId !== state.conversationId) {
    setComposer({ conversationId: state.conversationId, mode: { kind: 'chat' } })
    if (detailsOpen) {
      setDetailsOpen(false)
    }
  }
  const setMode = (mode: TurnMode) => setComposer({ conversationId: state.conversationId, mode })
  const project = state.selectedProject
  if (!project) {
    return null
  }
  const role = resolveProjectRole(project, state)
  const owner = role === 'owner'
  const canManageMembers = canManageProjectMembers(role)
  const readOnly = project.status === 'archived'
  const editableRepos = canManageMembers && !readOnly

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      <Tabs
        className="min-h-0 flex-1"
        value={state.activeTab}
        onValueChange={(value) => {
          if (
            value === 'chat' ||
            value === 'repositories' ||
            value === 'context' ||
            value === 'proposals' ||
            value === 'plans'
          ) {
            store.setActiveTab(value)
            if (value === 'context') {
              void store.loadMemoryStatus()
            }
          }
        }}
      >
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border pb-1">
          <TabsList variant="line" className="min-w-0 max-w-full overflow-x-auto">
            <TabsTrigger value="chat">
              {t('projectAssistant.conversation', 'Conversation')}
            </TabsTrigger>
            <TabsTrigger value="repositories">
              {t('projectAssistant.repositories', 'Repositories')}
            </TabsTrigger>
            <TabsTrigger value="context">{t('projectAssistant.context', 'Context')}</TabsTrigger>
            <TabsTrigger value="proposals">
              {t('projectAssistant.proposals', 'Suggested context')}
            </TabsTrigger>
            <TabsTrigger value="plans">{t('projectAssistant.plans', 'Plans')}</TabsTrigger>
          </TabsList>
          <div className="flex shrink-0 items-center gap-1">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  data-workspace-details-trigger=""
                  aria-label={t('projectAssistant.workspaceDetails', 'Workspace details')}
                  aria-expanded={detailsOpen}
                  onClick={() => setDetailsOpen((prev) => !prev)}
                >
                  <Ellipsis />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {t('projectAssistant.workspaceDetails', 'Workspace details')}
              </TooltipContent>
            </Tooltip>
            {account}
          </div>
        </header>

        {project.status === 'archived' && (
          <p role="status" className="text-sm text-muted-foreground">
            {t(
              'projectAssistant.readOnly',
              'This workspace is archived. Restore it to make changes.'
            )}
          </p>
        )}

        {state.subscriptionError && state.subscriptionError.code !== 'unsupported-capability' && (
          <div className="space-y-2">
            <AssistantError error={state.subscriptionError} />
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

        <TabsContent
          value="chat"
          forceMount
          className="flex min-h-0 flex-col data-[state=inactive]:hidden"
        >
          <AssistantChat
            key={state.conversationId}
            store={store}
            state={state}
            readOnly={readOnly}
            canManageRepositories={editableRepos}
            mode={composer.mode}
            setMode={setMode}
          />
        </TabsContent>
        <TabsContent value="repositories" className="min-h-0 overflow-hidden">
          {state.session.kind === 'ready' && state.session.value.kind === 'signed-in' && (
            <div className="h-full overflow-y-auto scrollbar-sleek">
              <ProjectFolderSettings
                key={JSON.stringify([project.id, state.session.value.subject])}
                projectId={project.id}
                projectName={project.name}
                expectedSubject={state.session.value.subject}
                readOnly={readOnly}
              />
              <Suspense>
                <WorkspaceRepositories
                  key={`${project.id}:${state.session.value.subject}`}
                  project={project}
                  subject={state.session.value.subject}
                  store={store}
                  state={state}
                  editable={editableRepos}
                  busy={state.pending !== null}
                />
              </Suspense>
            </div>
          )}
        </TabsContent>
        <TabsContent
          value="context"
          forceMount
          className="min-h-0 overflow-hidden data-[state=inactive]:hidden"
        >
          <div className="h-full overflow-y-auto scrollbar-sleek">
            <AssistantContext
              key={state.roomAccessRevision}
              store={store}
              state={state}
              readOnly={readOnly}
            />
          </div>
        </TabsContent>
        <TabsContent
          value="proposals"
          forceMount
          className="min-h-0 overflow-hidden data-[state=inactive]:hidden"
        >
          <div className="h-full overflow-y-auto scrollbar-sleek">
            <AssistantProposals
              key={state.roomAccessRevision}
              store={store}
              state={state}
              readOnly={readOnly}
            />
          </div>
        </TabsContent>
        <TabsContent
          value="plans"
          forceMount
          className="min-h-0 overflow-hidden data-[state=inactive]:hidden"
        >
          <div className="h-full overflow-y-auto scrollbar-sleek">
            <AssistantPlans
              key={state.roomAccessRevision}
              store={store}
              state={state}
              readOnly={readOnly}
              active={state.activeTab === 'plans'}
              compose={(mode) => {
                setMode(mode)
                store.setActiveTab('chat')
              }}
            />
          </div>
        </TabsContent>
      </Tabs>

      <WorkspaceDetailsDrawer
        open={detailsOpen}
        onOpenChange={setDetailsOpen}
        project={project}
        role={role}
        owner={owner}
        canManageMembers={canManageMembers}
        readOnly={readOnly}
        store={store}
        state={state}
      />
    </div>
  )
}
