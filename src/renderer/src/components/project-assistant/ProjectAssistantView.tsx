import { TooltipProvider } from '@/components/ui/tooltip'
import { useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ProjectAssistantBridge, TurnMode } from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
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
import { AssistantAccount, AssistantAuth } from './AssistantAuth'
import { AssistantWorkspaces, AssistantWorkspaceHeader } from './AssistantWorkspaces'
import { AssistantChat } from './AssistantChat'
import { AssistantContext } from './AssistantContext'
import { AssistantProposals } from './AssistantProposals'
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
  return (
    <main
      key={state.session.value.subject}
      className="flex h-full min-h-0 flex-col bg-background text-foreground"
      aria-label={translate('projectAssistant.title', 'Workspaces')}
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
        <AssistantBackButton onClose={onClose} />
        <h1 className="mr-auto text-sm font-semibold">
          {translate('projectAssistant.title', 'Workspaces')}
        </h1>
        <AssistantAccount
          store={store}
          busy={state.pending !== null}
          email={state.session.value.email}
        />
      </header>
      {state.actionError && (
        <div className="border-b border-border p-4">
          <AssistantError error={state.actionError} />
          <Button variant="ghost" size="sm" onClick={store.clearError}>
            {translate('projectAssistant.dismiss', 'Dismiss')}
          </Button>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-sleek lg:flex-row">
        {navigation && (
          <div className="flex min-h-0 w-full shrink-0 border-b border-border lg:w-64 lg:border-r lg:border-b-0">
            <AssistantWorkspaces store={store} state={state} />
          </div>
        )}
        <div className="min-w-0 flex-1 p-4">
          {state.selectedProject ? (
            <WorkspaceContent key={state.selectedProject.id} store={store} state={state} />
          ) : (
            <AssistantEmpty>
              {translate(
                'projectAssistant.chooseWorkspace',
                'Choose a workspace or create one to get started.'
              )}
            </AssistantEmpty>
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
  state
}: {
  store: ProjectAssistantStore
  state: AssistantState
}) {
  const [tab, setTab] = useState({ conversationId: state.conversationId, value: 'chat' })
  if (tab.conversationId !== state.conversationId) {
    setTab({ conversationId: state.conversationId, value: 'chat' })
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
  const readOnly = project.status === 'archived'
  return (
    <div className="space-y-4">
      <AssistantWorkspaceHeader project={project} store={store} busy={state.pending !== null} />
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
        value={tab.value}
        onValueChange={(value) => {
          setTab({ conversationId: state.conversationId, value })
          if (value === 'context') {
            void store.loadMemoryStatus()
          }
        }}
      >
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
        <TabsContent value="chat" forceMount className="data-[state=inactive]:hidden">
          <AssistantChat
            store={store}
            state={state}
            readOnly={readOnly}
            mode={composer.mode}
            setMode={setMode}
          />
        </TabsContent>
        <TabsContent value="context" forceMount className="data-[state=inactive]:hidden">
          <AssistantContext store={store} state={state} readOnly={readOnly} />
        </TabsContent>
        <TabsContent value="proposals" forceMount className="data-[state=inactive]:hidden">
          <AssistantProposals store={store} state={state} readOnly={readOnly} />
        </TabsContent>
        <TabsContent value="plans" forceMount className="data-[state=inactive]:hidden">
          <AssistantPlans
            store={store}
            state={state}
            readOnly={readOnly}
            compose={(mode) => {
              setMode(mode)
              setTab({ conversationId: state.conversationId, value: 'chat' })
            }}
          />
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
