import { useState } from 'react'
import {
  ExecutionCheckoutSchema,
  type ExecutionCheckout,
  LegacyExecutionAgents,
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
import { ExecutionCheckoutFields } from './ExecutionCheckoutFields'
import { WorkChoice } from './PlanWorkFields'
import { teamWorkLabel } from './team-work-labels'

export const executionAgentNames = {
  codex: 'Codex',
  claude: 'Claude Code',
  kimi: 'Kimi Code',
  pi: 'Pi'
}
type Run = OperationOutput<'getPlanExecution'>['runs'][number]
type Hosts = OperationOutput<'listExecutionHosts'>
type Agent = Run['agent']

export function PlanDispatchDialog({
  state,
  store,
  version,
  revision,
  configuration,
  previousAgent,
  hosts,
  run
}: {
  state: AssistantState
  store: ProjectAssistantStore
  version: PlanVersion
  revision: number
  configuration?: OperationOutput<'getPlanExecution'>['configuration']
  previousAgent?: Agent
  hosts: Hosts
  run?: Run
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [hostId, setHostId] = useState('')
  const [agent, setAgent] = useState<Agent>()
  const [verifier, setVerifier] = useState<Run['verifier']>()
  const [checkout, setCheckout] = useState<ExecutionCheckout>({})
  const [start, setStart] = useState<'' | 'fresh' | 'worktree' | 'commit'>('fresh')
  const previous = configuration?.previous
  const locale = useIntlLocale()
  const plan =
    state.plans.kind === 'ready'
      ? state.plans.value.items.find((item) => item.id === version.planId)
      : null
  const host = hosts.hosts.find((item) => item.id === hostId)
  const canResume = !!(
    previous?.canResume &&
    host?.id === previous.hostId &&
    host?.capabilities?.rework &&
    !run
  )
  const canRestore = !!(previous?.headSha && host?.capabilities?.rework && !run)
  const eligibleStart =
    start === 'worktree' ? canResume : start === 'commit' ? canRestore : start === 'fresh'
  const available = host?.capabilities?.agents ?? LegacyExecutionAgents
  const defaultAgent =
    start === 'worktree' && canResume ? available.find((item) => item === previousAgent) : undefined
  const selectedAgent =
    agent === undefined ? (defaultAgent ?? available[0]) : available.find((item) => item === agent)
  const verifiers =
    host?.supportsVerification && selectedAgent && selectedAgent !== 'pi'
      ? available.filter(
          (item): item is 'codex' | 'claude' =>
            (item === 'codex' || item === 'claude') && item !== selectedAgent
        )
      : []
  const missingVerifier = verifier !== undefined && !verifiers.includes(verifier)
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
          const previousHost =
            previous?.canResume &&
            !run &&
            hosts.hosts.find(
              (item) =>
                item.id === previous.hostId &&
                item.capabilities?.rework &&
                item.capabilities.agents.length
            )
          const first =
            (previousHost ||
              hosts.hosts.find(
                (item) => !item.capabilities || item.capabilities.agents.length > 0
              )) ??
            hosts.hosts[0]
          setHostId(first?.id ?? '')
          setCheckout(configuration?.effective ?? {})
          setStart(previousHost ? 'worktree' : previous && !run ? '' : 'fresh')
          setAgent(undefined)
          setVerifier(undefined)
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
          disabled={
            busy ||
            (configuration && configuration.revision !== revision) ||
            !hosts.hosts.length ||
            (!!run && !replaceable)
          }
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
            if (previous && !run) {
              setStart(
                value === previous.hostId &&
                  previous.canResume &&
                  hosts.hosts.find((h) => h.id === value)?.capabilities?.rework
                  ? 'worktree'
                  : ''
              )
            }
            setAgent(undefined)
            setVerifier(undefined)
          }}
        />
        <WorkChoice
          title={teamWorkLabel('agent')}
          value={selectedAgent ?? ''}
          disabled={busy || !host || available.length === 0}
          options={available.map((value) => ({ value, label: executionAgentNames[value] }))}
          change={(value) => {
            setAgent(available.find((item) => item === value))
            setVerifier(undefined)
          }}
        />
        {(verifiers.length > 0 || missingVerifier) && (
          <div className="space-y-1">
            <WorkChoice
              title={t('projectAssistant.verificationAgent', 'Verification agent')}
              value={verifier ?? 'none'}
              disabled={busy}
              options={[
                {
                  value: 'none',
                  label: t('projectAssistant.noVerificationAgent', 'No second agent')
                },
                ...verifiers.map((value) => ({ value, label: executionAgentNames[value] }))
              ]}
              change={(value) => setVerifier(verifiers.find((item) => item === value))}
            />
            {verifier && (
              <p className="text-xs text-muted-foreground">
                {missingVerifier
                  ? t(
                      'projectAssistant.verifierUnavailable',
                      'Choose an available verification agent.'
                    )
                  : t(
                      'projectAssistant.verificationHint',
                      'After execution, this agent checks the files against the acceptance criteria. The assigned person makes the final decision.'
                    )}
              </p>
            )}
          </div>
        )}
        {configuration && (
          <>
            {previous && !run && (
              <WorkChoice
                title={t('projectAssistant.reworkFrom', 'Start this round from')}
                value={start}
                disabled={busy}
                change={(value) => {
                  if (value === 'fresh' || value === 'worktree' || value === 'commit') {
                    setStart(value)
                  }
                }}
                options={[
                  ...(canResume
                    ? [
                        {
                          value: 'worktree',
                          label: t(
                            'projectAssistant.continueWorktree',
                            'Continue previous worktree · {{branch}}',
                            { branch: previous.branch }
                          )
                        }
                      ]
                    : []),
                  ...(canRestore
                    ? [
                        {
                          value: 'commit',
                          label: t(
                            'projectAssistant.restoreCommit',
                            'Restore commit {{sha}} (committed files only)',
                            { sha: previous.headSha?.slice(0, 12) }
                          )
                        }
                      ]
                    : []),
                  {
                    value: 'fresh',
                    label: t('projectAssistant.startFresh', 'Start from the base branch')
                  }
                ]}
              />
            )}
            {previous && !run && !canResume && (
              <p className="text-xs text-muted-foreground">
                {!previous.headSha
                  ? t(
                      'projectAssistant.missingGitDelivery',
                      'The previous host reported no Git delivery. Choose how to start this round.'
                    )
                  : t(
                      'projectAssistant.reworkHostHint',
                      'Uncommitted files stay in the previous worktree on {{host}}.',
                      {
                        host:
                          hosts.hosts.find((h) => h.id === previous.hostId)?.label ??
                          previous.hostId
                      }
                    )}
              </p>
            )}
            {start === 'fresh' && (
              <p className="text-xs text-muted-foreground">
                {
                  {
                    plan: t('projectAssistant.planCheckoutSource', 'Defaults from this plan'),
                    workspace: t(
                      'projectAssistant.workspaceCheckoutSource',
                      'Defaults from this workspace'
                    ),
                    conversation: t(
                      'projectAssistant.conversationCheckoutSource',
                      'Prefilled from the plan conversation'
                    ),
                    host: t('projectAssistant.hostCheckoutSource', 'Defaults from the paired host')
                  }[configuration.source]
                }
              </p>
            )}
            <ExecutionCheckoutFields
              value={previous && start !== 'fresh' ? previous.checkout : checkout}
              change={setCheckout}
              candidates={configuration.candidates}
              disabled={busy || start !== 'fresh'}
            />
          </>
        )}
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
            disabled={
              busy ||
              missingVerifier ||
              !eligibleStart ||
              (start === 'fresh' && !ExecutionCheckoutSchema.safeParse(checkout).success) ||
              !host ||
              !selectedAgent ||
              (!!run && !replaceable)
            }
            onClick={async () => {
              if (!host || !selectedAgent || !start || !eligibleStart || missingVerifier) {
                return
              }
              if (
                await store.dispatchPlanExecution({
                  planId: version.planId,
                  expectedRevision: revision,
                  hostId: host.id,
                  agent: selectedAgent,
                  ...(verifier && { verifier }),
                  ...(configuration && {
                    start,
                    ...(start === 'fresh' ? { checkout } : { previousRunId: previous?.runId })
                  }),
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
