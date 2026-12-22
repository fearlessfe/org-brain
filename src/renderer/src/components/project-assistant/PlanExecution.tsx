import { ParallelDispatch, ParallelProgress } from './PlanParallelDelivery'
import { ChevronRight } from 'lucide-react'
import { useBoundedHostRows } from '@/components/host-picker/use-bounded-host-rows'
import { HostListSearchField } from '@/components/host-picker/HostListSearchField'
import { HostListOverflowNote } from '@/components/host-picker/HostListOverflowNote'
import { installWindowVisibilityTimeoutPoller } from '@/lib/window-activity/window-visibility-timeout-poller'
import { CheckoutDefaultsEditor } from './ExecutionCheckoutFields'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useEffect, useId, useState } from 'react'
import type { OperationOutput, PlanVersion } from '@orca-cloud/project-assistant-contract'
import type { ConnectionCopyResult } from '@/store/project-assistant/connection-clipboard'
import { ConnectionCopyFeedback } from './ConnectionCopyFeedback'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantError, AssistantResource } from './AssistantFeedback'
import { PlanDispatchDialog, executionAgentNames } from './PlanDispatchDialog'
import { DeliverableText } from './PlanDeliverable'
import { teamWorkLabel } from './team-work-labels'

type Props = {
  state: AssistantState
  store: ProjectAssistantStore
  version: PlanVersion
  work: OperationOutput<'getPlanWork'>
  canDispatch: boolean
  active: boolean
}
export function PlanExecution({ state, store, version, work, canDispatch, active }: Props) {
  const t = useTranslate()
  const hosts = state.executionHosts
  const data = state.planExecution
  const runs = data.kind === 'ready' && data.value.planId === version.planId ? data.value.runs : []
  const configuration =
    data.kind === 'ready' && data.value.planId === version.planId
      ? data.value.configuration
      : undefined
  const defaults = configuration && canDispatch && (
    <CheckoutDefaultsEditor
      key={version.planId}
      saved={configuration.plan}
      effective={configuration.effective}
      candidates={configuration.candidates}
      title={t('projectAssistant.planCheckout', 'Plan repository and base branch')}
      busy={state.pending !== null}
      save={(checkout) =>
        store.setPlanCheckout({ planId: version.planId, expected: configuration.plan, checkout })
      }
    />
  )
  const latestStart = work.events.find((event) => event.action.kind === 'start')?.revision
  const currentRun = runs.find(
    (run) =>
      (latestStart === undefined || run.attempt === latestStart) &&
      ['queued', 'claimed', 'running'].includes(run.phase)
  )

  const inFlight = work.stage === 'in-progress' && !!currentRun
  useEffect(() => {
    if (!active) {
      return
    }
    void store.loadExecution()
    void store.loadExecutionHosts()
  }, [store, version.planId, active, work.revision])
  useEffect(() => {
    if (!active || !inFlight) {
      return undefined
    }
    return installWindowVisibilityTimeoutPoller({
      run: ({ trigger }) => {
        if (trigger === 'install') {
          return
        }
        return Promise.all([store.loadExecution(), store.loadPlanWork()]).then(() => undefined)
      },
      getDelayMs: () => 5000
    })
  }, [store, inFlight, active])
  if (data.kind === 'error' && ['unsupported-capability', 'not-found'].includes(data.error.code)) {
    return null
  }
  if (!work.taskId) {
    return defaults ?? null
  }
  return (
    <section
      className="space-y-3 border-t border-border pt-3"
      aria-label={teamWorkLabel('execution')}
    >
      <div className="flex items-center gap-2">
        <h4 className="mr-auto font-medium">{teamWorkLabel('execution')}</h4>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            void store.loadExecution()
            void store.loadExecutionHosts()
            void store.loadPlanWork()
          }}
        >
          {teamWorkLabel('refresh')}
        </Button>
      </div>
      {defaults}
      {work.stage === 'in-progress' && canDispatch && (
        <AssistantResource resource={hosts} retry={() => void store.loadExecutionHosts()}>
          {(items) => (
            <>
              {data.kind === 'ready' && data.value.planId === version.planId && (
                <div className="flex flex-wrap gap-2">
                  <PlanDispatchDialog
                    key={currentRun?.runId ?? version.planId}
                    state={state}
                    store={store}
                    version={version}
                    revision={work.revision}
                    configuration={configuration}
                    previousAgent={
                      runs.find((item) => item.runId === configuration?.previous?.runId)?.agent
                    }
                    hosts={items}
                    run={currentRun}
                  />
                  {!currentRun && (
                    <>
                      <ParallelDispatch
                        key={work.revision}
                        state={state}
                        store={store}
                        version={version}
                        work={work}
                        hosts={items.hosts}
                      />
                      {runs[0]?.parallel &&
                        runs[0].attempt === latestStart &&
                        runs[0].phase === 'failed' &&
                        runs[0].verdict === 'exited' && (
                          <ParallelDispatch
                            key={runs[0].runId}
                            state={state}
                            store={store}
                            version={version}
                            work={work}
                            hosts={items.hosts}
                            retry={runs[0]}
                          />
                        )}
                    </>
                  )}
                </div>
              )}
              {!items.hosts.length && (
                <p className="text-xs text-muted-foreground">
                  {t(
                    'projectAssistant.noExecutionHostPaired',
                    'Pair an execution host below to dispatch this task.'
                  )}
                </p>
              )}
            </>
          )}
        </AssistantResource>
      )}
      {state.selectedProject?.status === 'active' && <HostPairing state={state} store={store} />}
      <AssistantResource resource={data} retry={() => void store.loadExecution()}>
        {(page) =>
          page.planId === version.planId && (
            <ol className="space-y-2">
              {page.runs.map((run) => (
                <li className="space-y-1 border-t border-border pt-2" key={run.runId}>
                  <p>
                    {run.parallel
                      ? t('projectAssistant.parallelPair', 'Codex + Claude Code')
                      : executionAgentNames[run.agent]}
                    {run.verifier && ` → ${executionAgentNames[run.verifier]}`} ·{' '}
                    {hosts.kind === 'ready'
                      ? (hosts.value.hosts.find((h) => h.id === run.hostId)?.label ?? run.hostId)
                      : run.hostId}{' '}
                    · {teamWorkLabel(run.phase)}
                  </p>
                  {run.revocation && (
                    <p
                      className={
                        run.revocation.stopConfirmed
                          ? 'text-xs text-muted-foreground'
                          : 'text-xs text-destructive'
                      }
                    >
                      {run.revocation.stopConfirmed
                        ? t(
                            'projectAssistant.runStoppedAfterRevocation',
                            'Stopped after revocation'
                          )
                        : t(
                            'projectAssistant.runRevokedAwaitingStop',
                            'Revoked — waiting for local stop'
                          )}
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    {teamWorkLabel('attempt')} #{run.attempt} · {teamWorkLabel(run.verdict)} ·{' '}
                    {run.runId}
                  </p>
                  <ParallelProgress
                    run={run}
                    criteria={run.attempt === latestStart ? work.criteria : undefined}
                  />
                  {run.artifact && (
                    <p className="whitespace-pre-wrap break-words">
                      {teamWorkLabel('artifact')} · <DeliverableText text={run.artifact} />
                    </p>
                  )}
                  {run.evidence && (
                    <p className="whitespace-pre-wrap break-words">
                      {teamWorkLabel('evidence')} · <DeliverableText text={run.evidence} />
                    </p>
                  )}
                </li>
              ))}
            </ol>
          )
        }
      </AssistantResource>
    </section>
  )
}
export function HostPairing({
  state,
  store
}: {
  state: AssistantState
  store: ProjectAssistantStore
}) {
  const t = useTranslate()
  const id = useId()
  const rows = useBoundedHostRows(
    state.executionHosts.kind === 'ready' ? state.executionHosts.value.hosts : []
  )
  const intlLocale = useIntlLocale()
  const [label, setLabel] = useState('')
  const [copied, setCopied] = useState<ConnectionCopyResult | null>(null)
  return (
    <details
      className="group"
      onToggle={(event) => {
        if (event.currentTarget.open) {
          void store.loadExecutionHosts()
        }
      }}
    >
      <summary className="flex w-full cursor-pointer list-none items-center gap-1 rounded-md py-2 text-left text-sm font-medium outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:hover:bg-accent/50 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 shrink-0 group-open:rotate-90" />
        <span>{teamWorkLabel('manageHosts')}</span>
      </summary>
      <div className="space-y-3 py-2">
        <p className="text-xs text-muted-foreground">{teamWorkLabel('pairHelp')}</p>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={async (e) => {
            e.preventDefault()
            setCopied(null)
            const result = await store.pairExecutionHost(label)
            if (result) {
              setCopied(result)
              setLabel('')
            }
          }}
        >
          <div className="space-y-1">
            <Label htmlFor={id}>{teamWorkLabel('hostName')}</Label>
            <Input
              id={id}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              required
              maxLength={128}
            />
          </div>
          <Button
            size="sm"
            variant="outline"
            type="submit"
            disabled={!label.trim() || state.pending !== null}
          >
            {teamWorkLabel('pair')}
          </Button>
        </form>
        {copied && (
          <ConnectionCopyFeedback
            result={copied}
            message={teamWorkLabel('paired')}
            dismiss={() => setCopied(null)}
          />
        )}
        {rows.searchable && <HostListSearchField value={rows.query} onChange={rows.setQuery} />}
        {state.executionHosts.kind === 'error' && (
          <AssistantError
            error={state.executionHosts.error}
            retry={() => void store.loadExecutionHosts()}
          />
        )}
        {state.executionHosts.kind === 'ready' && state.executionHosts.value.hosts.length === 0 && (
          <p className="text-xs text-muted-foreground">
            {t(
              'projectAssistant.noHostsPairedYet',
              'No execution hosts paired for your account yet.'
            )}
          </p>
        )}
        {state.executionHosts.kind === 'ready' && (
          <ul>
            {rows.shown.map((h) => (
              <li className="flex items-center gap-2" key={h.id}>
                <span>
                  {h.label} ·{' '}
                  {h.lastSeen
                    ? new Date(h.lastSeen).toLocaleString(intlLocale)
                    : teamWorkLabel('awaitingHost')}
                </span>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={state.pending !== null}
                  onClick={() => void store.revokeExecutionHost(h.id)}
                >
                  {teamWorkLabel('revokeHost')}
                </Button>
              </li>
            ))}
          </ul>
        )}
        <HostListOverflowNote hiddenCount={rows.hiddenCount} />
      </div>
    </details>
  )
}
