import { useState } from 'react'
import {
  ExecutionAgentSchema,
  type OperationOutput,
  type PlanVersion
} from '@orca-cloud/project-assistant-contract'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { DialogCancel } from '@/components/ui/dialog-parts'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/components/ui/dialog'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantError } from './AssistantFeedback'
import { WorkChoice } from './PlanWorkFields'
import { teamWorkLabel } from './team-work-labels'

export const executionAgentNames = { codex: 'Codex', claude: 'Claude Code', kimi: 'Kimi Code' }
type Run = OperationOutput<'getPlanExecution'>['runs'][number]
type Hosts = OperationOutput<'listExecutionHosts'>
type Agent = Run['agent']

export function PlanDispatchDialog({
  state,
  store,
  version,
  revision,
  hosts,
  run
}: {
  state: AssistantState
  store: ProjectAssistantStore
  version: PlanVersion
  revision: number
  hosts: Hosts
  run?: Run
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [hostId, setHostId] = useState('')
  const [agent, setAgent] = useState<Agent>()
  const locale = useIntlLocale()
  const plan =
    state.plans.kind === 'ready'
      ? state.plans.value.items.find((item) => item.id === version.planId)
      : null
  const host = hosts.hosts.find((item) => item.id === hostId)
  const available = host?.capabilities?.agents ?? ExecutionAgentSchema.options
  const selectedAgent =
    agent === undefined ? available[0] : available.find((item) => item === agent)
  const busy = state.pending !== null
  const replaceable =
    hosts.canReassign && (run?.phase === 'queued' || run?.verdict === 'unverifiable')
  const title = run
    ? t('projectAssistant.reassignTask', 'Reassign task')
    : teamWorkLabel('dispatch')

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) {
          return
        }
        if (next) {
          const first =
            hosts.hosts.find((item) => !item.capabilities || item.capabilities.agents.length > 0) ??
            hosts.hosts[0]
          setHostId(first?.id ?? '')
          setAgent(undefined)
          store.clearError()
          void store.loadExecutionHosts()
        }
        setOpen(next)
      }}
    >
      <DialogTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !hosts.hosts.length || (!!run && !replaceable)}
        >
          {title}
        </Button>
      </DialogTrigger>
      <DialogContent size="form" surface="security" scrollable phoneSheet busy={busy}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {plan && `${plan.title} · `}
            {t('projectAssistant.dispatchPlanVersion', 'Plan version {{version}}', {
              version: version.version
            })}
          </DialogDescription>
        </DialogHeader>
        {run && (
          <p className="text-sm">
            {t(
              'projectAssistant.reassignRunNotice',
              'The previous run may still be working on its host. Reassigning closes that run to further reports and queues a new one.'
            )}
          </p>
        )}
        <WorkChoice
          title={teamWorkLabel('host')}
          value={host?.id ?? ''}
          disabled={busy}
          options={hosts.hosts.map((item) => ({ value: item.id, label: item.label }))}
          change={(value) => {
            setHostId(value)
            setAgent(undefined)
          }}
        />
        <WorkChoice
          title={teamWorkLabel('agent')}
          value={selectedAgent ?? ''}
          disabled={busy || !host || available.length === 0}
          options={available.map((value) => ({ value, label: executionAgentNames[value] }))}
          change={(value) => setAgent(available.find((item) => item === value))}
        />
        {host && (
          <p className="text-xs text-muted-foreground">
            {host.capabilities
              ? available.length === 0
                ? t(
                    'projectAssistant.noInstalledAgents',
                    'No supported agent was found on this host.'
                  )
                : t('projectAssistant.agentCheckTime', 'Agent availability checked {{time}}.', {
                    time: new Date(host.capabilities.checkedAt).toLocaleString(locale)
                  })
              : t(
                  'projectAssistant.agentAvailabilityUnknown',
                  'This host has not reported its installed agents. Verify the selected agent is installed before dispatching.'
                )}
          </p>
        )}
        {state.actionError && <AssistantError error={state.actionError} />}
        <DialogFooter>
          <DialogCancel variant="ghost" />
          <Button
            disabled={busy || !host || !selectedAgent || (!!run && !replaceable)}
            onClick={async () => {
              if (!host || !selectedAgent) {
                return
              }
              if (
                await store.dispatchPlanExecution({
                  planId: version.planId,
                  expectedRevision: revision,
                  hostId: host.id,
                  agent: selectedAgent,
                  ...(run && { replaceRunId: run.runId })
                })
              ) {
                setOpen(false)
              }
            }}
          >
            {run ? t('projectAssistant.endRunAndReassign', 'End run and reassign') : title}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
