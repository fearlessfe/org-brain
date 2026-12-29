import { openWorkTarget } from '@/store/project-assistant/open-work-target'
import { PersonalWorkPage } from './PersonalWorkPage'
import { useWorkspaceStartup, useWorkBadge } from './use-workspace-refresh'
import { WorkspacePageHeader } from './WorkspaceLinks'
import { WorkspaceContent } from './WorkspaceContent'
import { AssistantLocalSessionPane } from './AssistantLocalSessionPane'
import { JieshengWelcome } from './JieshengIntroduction'
import { ArrowLeft, UserRound } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ProjectAssistantBridge } from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { TooltipProvider, Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { useMediaQuery } from '@/hooks/use-media-query'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import {
  ProjectAssistantProvider,
  useProjectAssistantContext,
  useAssistantState
} from './ProjectAssistantProvider'
import { AssistantAuth } from './AssistantAuth'
import { AssistantAccount } from './AssistantAccount'
import { AssistantWorkspaces } from './AssistantWorkspaces'
import { AssistantError, AssistantResource } from './AssistantFeedback'
import { AssistantMarkdown } from './AssistantMarkdown'
import { openVisibleMemory } from '@/store/project-assistant/open-visible-memory'
import { OrganizationMemoryPage } from './OrganizationMemoryPage'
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
  const t = useTranslate()
  const state = useAssistantState(store)
  useWorkspaceStartup(store, state.session)
  useWorkBadge(store, state)
  useTranslation()
  // Why a media query and not `lg:flex-row`: a later plugin stylesheet redefines `.flex-col` and would win.
  const sideBySide = useMediaQuery('(min-width: 64rem)')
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
              aria-label={t('projectAssistant.account', 'Account')}
            >
              <UserRound />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>{t('projectAssistant.account', 'Account')}</TooltipContent>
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
      aria-label={t('projectAssistant.title', 'Jiesheng')}
    >
      <h1 className="sr-only">{t('projectAssistant.title', 'Jiesheng')}</h1>
      {state.actionError && (
        <div className="border-b border-border p-4">
          <AssistantError error={state.actionError} />
          <Button variant="ghost" size="sm" onClick={store.clearError}>
            {t('projectAssistant.dismiss', 'Dismiss')}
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
          <WorkspacePageHeader store={store} state={state} account={account} />
          {state.workCapabilities.kind === 'ready' && state.workCapabilities.value.personalWork && (
            <div
              className={
                state.workspacePage === 'work'
                  ? 'mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col px-2 sm:px-6'
                  : 'hidden'
              }
            >
              <PersonalWorkPage
                key={state.roomAccessRevision}
                store={store}
                state={state}
                active={state.workspacePage === 'work'}
                onOpen={(resolved) => openWorkTarget(store, resolved)}
                onCount={store.setWorkCount}
              />
            </div>
          )}
          <div
            className={
              state.workspacePage === 'project' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'
            }
          >
            {state.selectedProject ? (
              <div
                className="flex min-h-0 min-w-0 flex-1"
                style={{ flexDirection: sideBySide ? 'row' : 'column' }}
              >
                <WorkspaceContent
                  key={state.selectedProject.id}
                  store={store}
                  state={state}
                  account={account}
                />
                {state.localSessionPane && (
                  <AssistantLocalSessionPane
                    key={state.localSessionPane.dispatchId}
                    target={state.localSessionPane}
                    store={store}
                    state={state}
                  />
                )}
              </div>
            ) : (
              <>
                <div className="flex shrink-0 justify-end">{account}</div>
                <JieshengWelcome />
              </>
            )}
          </div>
          {state.workCapabilities.kind === 'ready' &&
            state.workCapabilities.value.visibleMemory && (
              <OrganizationMemoryPage
                key={state.roomAccessRevision}
                store={store}
                state={state}
                active={state.workspacePage === 'memory'}
                onOpen={(item, source) => openVisibleMemory(store, item, source)}
              />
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
              <DialogTitle>{t('projectAssistant.source', 'Original source')}</DialogTitle>
              <DialogDescription>
                {t(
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
function AssistantBackButton({ onClose }: { onClose?: () => void }) {
  const t = useTranslate()
  if (!onClose) {
    return null
  }
  return (
    <Button variant="ghost" size="sm" onClick={onClose}>
      <ArrowLeft />
      {t('projectAssistant.back', 'Back')}
    </Button>
  )
}
