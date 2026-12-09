import { lazy, Suspense, useState, type ReactNode } from 'react'
import { Ellipsis, FolderGit2 } from 'lucide-react'
import type { TurnMode } from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useTranslate } from '@/i18n/use-translate'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import { AssistantWorkspaceHeader } from './AssistantWorkspaces'
import { AssistantChat } from './AssistantChat'
import { AssistantContext } from './AssistantContext'
import { AssistantProposals } from './AssistantProposals'
import { RoomAccessPanel } from './RoomAccessPanel'
import { WorkspaceMembershipSection } from './ProjectMembersPanel'
import { HostPairing } from './PlanExecution'
import { AssistantPlans } from './AssistantPlans'
import { AssistantError } from './AssistantFeedback'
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
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <header className="flex shrink-0 items-center justify-end gap-1">
        {state.activeTab === 'chat' && (
          <Button variant="ghost" size="sm" onClick={() => store.setActiveTab('repositories')}>
            <FolderGit2 />
            {t('projectAssistant.repositories', 'Repositories')}
          </Button>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('projectAssistant.workspaceDetails', 'Workspace details')}
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen(!detailsOpen)}
            >
              <Ellipsis />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {t('projectAssistant.workspaceDetails', 'Workspace details')}
          </TooltipContent>
        </Tooltip>
        {account}
      </header>
      {detailsOpen && (
        <>
          <AssistantWorkspaceHeader
            project={project}
            store={store}
            busy={state.pending !== null}
            owner={owner}
            role={role}
          />
          {!readOnly && <HostPairing state={state} store={store} />}
          <WorkspaceMembershipSection state={state} store={store} readOnly={readOnly} />
          {canManageMembers && state.conversationId && role && (
            <RoomAccessPanel state={state} store={store} readOnly={readOnly} viewerRole={role} />
          )}
        </>
      )}
      {!detailsOpen && project.status === 'archived' && (
        <p role="status" className="text-sm text-muted-foreground">
          {t(
            'projectAssistant.readOnly',
            'This workspace is archived. Restore it to make changes.'
          )}
        </p>
      )}
      {state.subscriptionError && (
        <div className="space-y-2">
          {state.subscriptionError.code === 'unsupported-capability' ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t(
                'projectAssistant.updatesUnavailable',
                'Live updates are unavailable. Refresh to see changes made in another window.'
              )}
            </p>
          ) : (
            <AssistantError error={state.subscriptionError} />
          )}
          <Button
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
            if (value === 'chat') {
              setDetailsOpen(false)
            }
            if (value === 'context') {
              void store.loadMemoryStatus()
            }
          }
        }}
      >
        {(detailsOpen || state.activeTab !== 'chat') && (
          <TabsList variant="line" className="max-w-full overflow-x-auto">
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
            mode={composer.mode}
            setMode={setMode}
          />
        </TabsContent>
        <TabsContent value="repositories" className="min-h-0 overflow-hidden">
          {state.session.kind === 'ready' && state.session.value.kind === 'signed-in' && (
            <div className="h-full overflow-y-auto scrollbar-sleek">
              <Suspense>
                <WorkspaceRepositories
                  key={`${project.id}:${state.session.value.subject}`}
                  project={project}
                  subject={state.session.value.subject}
                  store={store}
                  editable={canManageMembers && !readOnly}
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
            <AssistantContext store={store} state={state} readOnly={readOnly} />
          </div>
        </TabsContent>
        <TabsContent
          value="proposals"
          forceMount
          className="min-h-0 overflow-hidden data-[state=inactive]:hidden"
        >
          <div className="h-full overflow-y-auto scrollbar-sleek">
            <AssistantProposals store={store} state={state} readOnly={readOnly} />
          </div>
        </TabsContent>
        <TabsContent
          value="plans"
          forceMount
          className="min-h-0 overflow-hidden data-[state=inactive]:hidden"
        >
          <div className="h-full overflow-y-auto scrollbar-sleek">
            <AssistantPlans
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
    </div>
  )
}
