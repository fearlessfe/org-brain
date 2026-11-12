import { useEffect, useState, useSyncExternalStore } from 'react'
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
import {
  createProjectAssistantStore,
  type ProjectAssistantStore
} from '@/store/project-assistant/project-assistant-store'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import { AssistantAccount, AssistantAuth } from './AssistantAuth'
import { AssistantProjects, AssistantProjectHeader } from './AssistantProjects'
import { AssistantChat } from './AssistantChat'
import { AssistantContext } from './AssistantContext'
import { AssistantProposals } from './AssistantProposals'
import { AssistantPlans } from './AssistantPlans'
import { AssistantEmpty, AssistantError, AssistantResource } from './AssistantFeedback'
import { AssistantMarkdown } from './AssistantMarkdown'
import { AssistantSnapshot } from './AssistantSnapshot'

export function ProjectAssistantView({
  bridge = window.api.projectAssistant,
  onClose
}: {
  bridge?: ProjectAssistantBridge
  onClose?: () => void
}) {
  const [store] = useState(() => createProjectAssistantStore(bridge))
  const state = useSyncExternalStore(store.subscribe, store.getState)
  useTranslation()
  useEffect(() => {
    void store.start()
    return store.dispose
  }, [store])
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
      aria-label={translate('projectAssistant.title', 'Project assistant')}
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
        <AssistantBackButton onClose={onClose} />
        <h1 className="mr-auto text-sm font-semibold">
          {translate('projectAssistant.title', 'Project assistant')}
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
        <AssistantProjects store={store} state={state} />
        <div className="min-w-0 flex-1 p-4">
          {state.selectedProject ? (
            <ProjectContent key={state.selectedProject.id} store={store} state={state} />
          ) : (
            <AssistantEmpty>
              {translate(
                'projectAssistant.chooseProject',
                'Choose a project or create one to get started.'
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
function ProjectContent({ store, state }: { store: ProjectAssistantStore; state: AssistantState }) {
  const [tab, setTab] = useState('chat')
  const [mode, setMode] = useState<TurnMode>({ kind: 'chat' })
  const project = state.selectedProject
  if (!project) {
    return null
  }
  const readOnly = project.status === 'archived'
  return (
    <div className="space-y-4">
      <AssistantProjectHeader project={project} store={store} busy={state.pending !== null} />
      {state.subscriptionError && (
        <div className="space-y-2">
          <AssistantError error={state.subscriptionError} />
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
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList variant="line">
          <TabsTrigger value="chat">
            {translate('projectAssistant.conversation', 'Conversation')}
          </TabsTrigger>
          <TabsTrigger value="context">
            {translate('projectAssistant.context', 'Project context')}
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
            mode={mode}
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
              setTab('chat')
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
