import { useState, type ReactNode } from 'react'
import { ArrowLeft, Ellipsis, UserRound } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ProjectAssistantBridge, TurnMode } from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { TooltipProvider, Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import {
  ProjectAssistantProvider,
  useProjectAssistantContext,
  useAssistantState
} from './ProjectAssistantProvider'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import { AssistantAuth } from './AssistantAuth'
import { AssistantAccount } from './AssistantAccount'
import { AssistantWorkspaces, AssistantWorkspaceHeader } from './AssistantWorkspaces'
import { AssistantChat } from './AssistantChat'
import { AssistantContext } from './AssistantContext'
import { AssistantProposals } from './AssistantProposals'
import { MemberInput } from './TeamMembership'
import { teamWorkLabel as teamLabel } from './team-work-labels'
import { AssistantPlans } from './AssistantPlans'
import { AssistantEmpty, AssistantError, AssistantResource } from './AssistantFeedback'
import { AssistantMarkdown } from './AssistantMarkdown'
import { AssistantSnapshot } from './AssistantSnapshot'

export function ProjectAssistantView({
  bridge,
  onClose,
  navigation = true
}: {
  bridge?: ProjectAssistantBridge
  onClose?: () => void
  navigation?: boolean
}) {
  const store = useProjectAssistantContext()
  if (store) {
    return <AssistantViewContent store={store} onClose={onClose} navigation={navigation} />
  }
  return (
    <TooltipProvider delayDuration={400}>
      <ProjectAssistantProvider bridge={bridge}>
        <ProjectAssistantView onClose={onClose} navigation={navigation} />
      </ProjectAssistantProvider>
    </TooltipProvider>
  )
}

function AssistantViewContent({
  store,
  onClose,
  navigation
}: {
  store: ProjectAssistantStore
  onClose?: () => void
  navigation: boolean
}) {
  const state = useAssistantState(store)
  useTranslation()
  if (state.session.kind !== 'ready') {
    return (
      <main className="p-6">
        <AssistantBackButton onClose={onClose} />
        <AssistantResource
          resource={state.session}
          retry={() => {
            void store.start()
          }}
        >
          {() => null}
        </AssistantResource>
      </main>
    )
  }
  if (state.session.value.kind === 'signed-out') {
    return (
      <div className="h-full overflow-y-auto scrollbar-sleek p-4">
        <AssistantBackButton onClose={onClose} />
        <AssistantAuth store={store} state={state} />
      </div>
    )
  }
  const account = (
    <Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={translate('projectAssistant.account', 'Account')}
            >
              <UserRound />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>{translate('projectAssistant.account', 'Account')}</TooltipContent>
      </Tooltip>
      <PopoverContent align="end">
        <AssistantAccount
          store={store}
          busy={state.pending !== null}
          onReloadWorkspaces={() => void store.loadProjects()}
          email={state.session.value.email}
          subject={state.session.value.subject}
        />
      </PopoverContent>
    </Popover>
  )
  return (
    <main
      key={state.session.value.subject}
      className="flex h-full min-h-0 flex-col bg-background text-foreground"
      aria-label={translate('projectAssistant.title', 'Workspaces')}
    >
      <h1 className="sr-only">{translate('projectAssistant.title', 'Workspaces')}</h1>
      {state.actionError && (
        <div className="border-b border-border p-4">
          <AssistantError error={state.actionError} />
          <Button variant="ghost" size="sm" onClick={store.clearError}>
            {translate('projectAssistant.dismiss', 'Dismiss')}
          </Button>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
        {navigation && (
          <div className="flex min-h-0 w-full shrink-0 border-b border-border lg:w-64 lg:border-r lg:border-b-0">
            <AssistantWorkspaces store={store} state={state} />
          </div>
        )}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col px-4 pt-2 pb-4">
          {state.selectedProject ? (
            <WorkspaceContent
              key={state.selectedProject.id}
              store={store}
              state={state}
              account={account}
            />
          ) : (
            <>
              <div className="flex shrink-0 justify-end">{account}</div>
              <AssistantEmpty>
                {translate(
                  'projectAssistant.chooseWorkspace',
                  'Choose a workspace or create one to get started.'
                )}
              </AssistantEmpty>
            </>
          )}
        </div>
      </div>
      <AssistantSnapshot store={store} resource={state.snapshot} />
      <Dialog
        open={state.source.kind !== 'idle'}
        onOpenChange={(open) => {
          if (!open) {
            store.closeSource()
          }
        }}
      >
        <DialogContent>
          <div className="max-h-[80vh] overflow-y-auto scrollbar-sleek">
            <DialogHeader>
              <DialogTitle>{translate('projectAssistant.source', 'Original source')}</DialogTitle>
              <DialogDescription>
                {translate(
                  'projectAssistant.sourceDescription',
                  'This is the saved source of the context entry.'
                )}
              </DialogDescription>
            </DialogHeader>
            <AssistantResource resource={state.source}>
              {(source) =>
                'markdown' in source ? (
                  <AssistantMarkdown text={source.markdown} />
                ) : (
                  <p className="whitespace-pre-wrap text-sm">{source.text}</p>
                )
              }
            </AssistantResource>
          </div>
        </DialogContent>
      </Dialog>
    </main>
  )
}
function WorkspaceContent({
  store,
  state,
  account
}: {
  store: ProjectAssistantStore
  state: AssistantState
  account: ReactNode
}) {
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [tab, setTab] = useState({ conversationId: state.conversationId, value: 'chat' })
  if (tab.conversationId !== state.conversationId) {
    setTab({ conversationId: state.conversationId, value: 'chat' })
    setDetailsOpen(false)
  }
  const [composer, setComposer] = useState<{
    conversationId: typeof state.conversationId
    mode: TurnMode
  }>({
    conversationId: state.conversationId,
    mode: { kind: 'chat' }
  })
  if (composer.conversationId !== state.conversationId) {
    setComposer({ conversationId: state.conversationId, mode: { kind: 'chat' } })
  }
  const setMode = (mode: TurnMode) => setComposer({ conversationId: state.conversationId, mode })
  const project = state.selectedProject
  if (!project) {
    return null
  }
  const owner =
    state.session.kind === 'ready' &&
    state.session.value.kind === 'signed-in' &&
    project.owner === state.session.value.subject
  const readOnly = project.status === 'archived'
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <header className="flex shrink-0 items-center justify-end gap-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={translate('projectAssistant.workspaceDetails', 'Workspace details')}
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen(!detailsOpen)}
            >
              <Ellipsis />
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {translate('projectAssistant.workspaceDetails', 'Workspace details')}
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
          />
          {owner && !readOnly && state.conversationId && (
            <details>
              <summary>{teamLabel('roomMembers')}</summary>
              <MemberInput disabled={state.pending !== null} submit={store.shareRoom} />
            </details>
          )}
        </>
      )}
      {!detailsOpen && project.status === 'archived' && (
        <p role="status" className="text-sm text-muted-foreground">
          {translate(
            'projectAssistant.readOnly',
            'This workspace is archived. Restore it to make changes.'
          )}
        </p>
      )}
      {state.subscriptionError && (
        <div className="space-y-2">
          {state.subscriptionError.code === 'unsupported-capability' ? (
            <p role="status" className="text-sm text-muted-foreground">
              {translate(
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
              void store.refreshProject()
              void store.watchProject()
            }}
          >
            {translate('projectAssistant.refreshUpdates', 'Refresh and reconnect updates')}
          </Button>
        </div>
      )}
      <Tabs
        className="min-h-0 flex-1"
        value={tab.value}
        onValueChange={(value) => {
          setTab({ conversationId: state.conversationId, value })
          if (value === 'chat') {
            setDetailsOpen(false)
          }
          if (value === 'context') {
            void store.loadMemoryStatus()
          }
        }}
      >
        {detailsOpen && (
          <TabsList variant="line">
            <TabsTrigger value="chat">
              {translate('projectAssistant.conversation', 'Conversation')}
            </TabsTrigger>
            <TabsTrigger value="context">
              {translate('projectAssistant.context', 'Context')}
            </TabsTrigger>
            <TabsTrigger value="proposals">
              {translate('projectAssistant.proposals', 'Suggested context')}
            </TabsTrigger>
            <TabsTrigger value="plans">{translate('projectAssistant.plans', 'Plans')}</TabsTrigger>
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
              active={tab.value === 'plans'}
              compose={(mode) => {
                setMode(mode)
                setTab({ conversationId: state.conversationId, value: 'chat' })
              }}
            />
          </div>
        </TabsContent>
      </Tabs>
    </div>
  )
}

function AssistantBackButton({ onClose }: { onClose?: () => void }) {
  if (!onClose) {
    return null
  }
  return (
    <Button variant="ghost" size="sm" onClick={onClose}>
      <ArrowLeft />
      {translate('projectAssistant.back', 'Back')}
    </Button>
  )
}
