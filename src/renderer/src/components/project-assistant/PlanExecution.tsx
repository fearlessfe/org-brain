import { useIntlLocale } from '@/i18n/use-translate'
import { useEffect, useId, useState } from 'react'
import type {
  OperationInput,
  OperationOutput,
  PlanVersion
} from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantResource } from './AssistantFeedback'
import { WorkChoice } from './PlanWorkFields'
import { teamWorkLabel } from './team-work-labels'

const agentNames = { codex: 'Codex', claude: 'Claude Code', kimi: 'Kimi Code' }

type Props = {
  state: AssistantState
  store: ProjectAssistantStore
  version: PlanVersion
  work: OperationOutput<'getPlanWork'>
  canDispatch: boolean
  owner: boolean
  active: boolean
}
export function PlanExecution({ state, store, version, work, canDispatch, owner, active }: Props) {
  const [hostId, setHost] = useState('')
  const [agent, setAgent] = useState<OperationInput<'dispatchPlanExecution'>['agent']>('codex')
  const hosts = state.executionHosts
  const data = state.planExecution
  const runs = data.kind === 'ready' && data.value.planId === version.planId ? data.value.runs : []
  const latestStart = work.events.find((event) => event.action.kind === 'start')?.revision
  const inFlight =
    work.stage === 'in-progress' &&
    runs.some(
      (run) =>
        (latestStart === undefined || run.attempt === latestStart) &&
        ['queued', 'claimed', 'running'].includes(run.phase)
    )

  const host =
    hosts.kind === 'ready'
      ? (hosts.value.hosts.find((h) => h.id === hostId) ?? hosts.value.hosts[0])
      : null
  useEffect(() => {
    if (!active) {
      return
    }
    void store.loadExecution()
    void store.loadExecutionHosts()
  }, [store, version.planId, active])
  useEffect(() => {
    if (!active || !inFlight) {
      return
    }
    const timer = window.setInterval(() => {
      void store.loadExecution()
      void store.loadPlanWork()
    }, 5000)
    return () => window.clearInterval(timer)
  }, [store, inFlight, active])
  if (data.kind === 'error' && ['unsupported-capability', 'not-found'].includes(data.error.code)) {
    return null
  }
  const busy = state.pending !== null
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
      {work.stage === 'in-progress' && canDispatch && (
        <AssistantResource resource={hosts} retry={() => void store.loadExecutionHosts()}>
          {({ hosts: items }) => (
            <>
              {items.length > 0 && (
                <div className="flex flex-wrap items-end gap-2">
                  <WorkChoice
                    title={teamWorkLabel('host')}
                    value={host?.id ?? ''}
                    options={items.map((h) => ({ value: h.id, label: h.label }))}
                    change={setHost}
                  />
                  <WorkChoice
                    title={teamWorkLabel('agent')}
                    value={agent}
                    options={Object.entries(agentNames).map(([value, label]) => ({ value, label }))}
                    change={(v) => {
                      if (v === 'codex' || v === 'claude' || v === 'kimi') {
                        setAgent(v)
                      }
                    }}
                  />
                  <Button
                    size="sm"
                    disabled={busy || inFlight || !host}
                    onClick={() => {
                      if (host) {
                        void store.dispatchPlanExecution({
                          planId: version.planId,
                          expectedRevision: work.revision,
                          hostId: host.id,
                          agent
                        })
                      }
                    }}
                  >
                    {teamWorkLabel('dispatch')}
                  </Button>
                </div>
              )}
              {!items.length && !owner && <p>{teamWorkLabel('noHost')}</p>}
            </>
          )}
        </AssistantResource>
      )}
      {owner && state.selectedProject?.status === 'active' && (
        <HostPairing state={state} store={store} />
      )}
      <AssistantResource resource={data} retry={() => void store.loadExecution()}>
        {(page) =>
          page.planId === version.planId && (
            <ol className="space-y-2">
              {page.runs.map((run) => (
                <li className="space-y-1 border-t border-border pt-2" key={run.runId}>
                  <p>
                    {agentNames[run.agent]} ·{' '}
                    {hosts.kind === 'ready'
                      ? (hosts.value.hosts.find((h) => h.id === run.hostId)?.label ?? run.hostId)
                      : run.hostId}{' '}
                    · {teamWorkLabel(run.phase)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {teamWorkLabel('attempt')} #{run.attempt} · {teamWorkLabel(run.verdict)} ·{' '}
                    {run.runId}
                  </p>
                  {run.artifact && (
                    <p className="whitespace-pre-wrap break-words">
                      {teamWorkLabel('artifact')} · {run.artifact}
                    </p>
                  )}
                  {run.evidence && (
                    <p className="whitespace-pre-wrap break-words">
                      {teamWorkLabel('evidence')} · {run.evidence}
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
function HostPairing({ state, store }: { state: AssistantState; store: ProjectAssistantStore }) {
  const id = useId()
  const intlLocale = useIntlLocale()
  const [label, setLabel] = useState('')
  const [copied, setCopied] = useState(false)
  return (
    <details>
      <summary>{teamWorkLabel('manageHosts')}</summary>
      <div className="space-y-3 py-2">
        <p className="text-xs text-muted-foreground">{teamWorkLabel('pairHelp')}</p>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={async (e) => {
            e.preventDefault()
            setCopied(false)
            if (await store.pairExecutionHost(label)) {
              setCopied(true)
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
        {copied && <p role="status">{teamWorkLabel('paired')}</p>}
        {state.executionHosts.kind === 'ready' && (
          <ul>
            {state.executionHosts.value.hosts.map((h) => (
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
      </div>
    </details>
  )
}
