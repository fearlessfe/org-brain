import {
  splitSections,
  supportsParallelDelivery
} from '../../../../shared/project-assistant-parallel'
import { useState } from 'react'
import {
  ParallelPlanSchema,
  type ParallelPlan,
  type OperationOutput,
  type PlanVersion
} from '@orca-cloud/project-assistant-contract'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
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
import { executionAgentNames } from './PlanDispatchDialog'
import { teamWorkLabel } from './team-work-labels'

type Run = OperationOutput<'getPlanExecution'>['runs'][number]
type Host = OperationOutput<'listExecutionHosts'>['hosts'][number]
type Section = ParallelPlan['sections'][number]

export function ParallelDispatch({
  state,
  store,
  version,
  work,
  hosts,
  retry
}: {
  state: AssistantState
  store: ProjectAssistantStore
  version: PlanVersion
  work: OperationOutput<'getPlanWork'>
  hosts: Host[]
  retry?: Run
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [hostId, setHostId] = useState('')
  const [sections, setSections] = useState<Section[]>([])
  const choices = hosts.filter(supportsParallelDelivery)
  if (
    !choices.length ||
    (retry && !choices.some((h) => h.id === retry.hostId)) ||
    work.criteria.length < 2 ||
    work.criteria.length > 6 ||
    work.version !== version.version
  ) {
    return null
  }
  const retryJob = retry?.parallel
  const busy = state.pending !== null
  const title = retryJob
    ? t('projectAssistant.parallelRetry', 'Retry unfinished work')
    : t('projectAssistant.parallelSplit', 'Split document')
  const verifier = sections[0]?.agent === 'codex' ? 'claude' : 'codex'
  const valid = ParallelPlanSchema.safeParse({ sections }).success
  const change = (i: number, patch: Partial<Section>) =>
    setSections((current) => current.map((s, n) => (i === n ? { ...s, ...patch } : s)))
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) {
          return
        }
        if (next) {
          store.clearError()
          setHostId(retryJob && retry ? retry.hostId : choices[0].id)
          setSections(retryJob?.plan.sections ?? splitSections(work.criteria, version.markdown))
          void store.loadExecutionHosts()
        }
        setOpen(next)
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" disabled={busy}>
          {title}
        </Button>
      </DialogTrigger>
      <DialogContent
        className="h-auto"
        size="review"
        surface="security"
        scrollable
        phoneSheet
        busy={busy}
      >
        <DialogHeader>
          <DialogTitle>
            {title} ·{' '}
            {t('projectAssistant.dispatchPlanVersion', 'Plan version {{version}}', {
              version: work.version
            })}
          </DialogTitle>
          <DialogDescription>
            {t(
              'projectAssistant.parallelHelp',
              'One section per acceptance criterion. Agents work in separate folders. The host combines their text into delivery.md and submits it for human acceptance after review. No code changes.'
            )}
          </DialogDescription>
        </DialogHeader>
        <WorkChoice
          title={teamWorkLabel('host')}
          value={hostId}
          change={setHostId}
          disabled={busy || !!retryJob}
          options={choices.map((h) => ({ value: h.id, label: h.label }))}
        />
        <ol className="scrollbar-sleek min-h-0 divide-y divide-border overflow-y-auto px-1">
          {sections.map(({ agent, dependsOn }, i) => (
            <li key={work.criteria[i]} className="grid gap-2 py-3 sm:grid-cols-[1fr_auto] sm:gap-4">
              <div className="space-y-2">
                <div className="flex items-start gap-2 text-sm">
                  <span className="text-muted-foreground">#{i + 1}</span>
                  <span className="min-w-0 flex-1 break-words">{work.criteria[i]}</span>
                  {retryJob?.progress[i].state === 'done' && (
                    <span className="text-xs text-muted-foreground">
                      {t('projectAssistant.parallelReuse', 'Reuse result')}
                    </span>
                  )}
                </div>
                {i > 0 && (
                  <div className="flex flex-wrap items-center gap-3 pl-6">
                    <p className="text-xs text-muted-foreground">
                      {t('projectAssistant.parallelPrerequisites', 'Wait for')}
                    </p>
                    <div className="flex flex-wrap items-center gap-3">
                      {work.criteria.slice(0, i).map((criterion, n) => (
                        <Label key={criterion}>
                          <Checkbox
                            aria-label={`#${i + 1} ← #${n + 1}`}
                            checked={dependsOn.includes(n)}
                            disabled={busy || !!retryJob}
                            onCheckedChange={(checked) =>
                              change(i, {
                                dependsOn: checked
                                  ? [...dependsOn, n]
                                  : dependsOn.filter((d) => d !== n)
                              })
                            }
                          />
                          #{n + 1}
                        </Label>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              <div className="sm:w-36 [&_[data-slot=select-trigger]]:w-full">
                <WorkChoice
                  title={teamWorkLabel('agent')}
                  value={agent}
                  disabled={busy || !!retryJob}
                  options={(['codex', 'claude'] as const).map((value) => ({
                    label: executionAgentNames[value],
                    value
                  }))}
                  change={(v) => change(i, { agent: v === 'codex' ? 'codex' : 'claude' })}
                />
              </div>
            </li>
          ))}
        </ol>
        <p className="text-sm">
          {t('projectAssistant.parallelReview', 'All sections → Merge → {{agent}} review', {
            agent: executionAgentNames[verifier]
          })}
        </p>
        {!valid && (
          <p className="text-sm text-destructive">
            {t(
              'projectAssistant.parallelInvalid',
              'Assign at least one section without prerequisites to each agent.'
            )}
          </p>
        )}
        {state.actionError && <AssistantError error={state.actionError} />}
        <DialogFooter>
          <DialogCancel variant="ghost" />
          <Button
            disabled={busy || !valid || !choices.some((h) => h.id === hostId)}
            onClick={async () => {
              if (
                await store.dispatchPlanExecution({
                  planId: version.planId,
                  expectedRevision: work.revision,
                  agent: sections[0].agent,
                  verifier,
                  hostId,
                  start: 'fresh',
                  checkout: {},
                  parallel: { sections, ...(retryJob && retry && { retryOf: retry.runId }) }
                })
              ) {
                setOpen(false)
              }
            }}
          >
            {t('projectAssistant.parallelStart', 'Start parallel work')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function ParallelProgress({ run, criteria }: { run: Run; criteria?: string[] }) {
  const t = useTranslate()
  if (!run.parallel) {
    return null
  }
  const { plan, progress } = run.parallel
  const failed = run.phase === 'failed'
  return (
    <div className="space-y-1 py-2 text-sm">
      <ol className="space-y-2">
        {plan.sections.map(({ agent, dependsOn }, i) => {
          const item = progress[i]
          const blocked = dependsOn.some((n) => progress[n].state !== 'done')
          const status =
            item.state === 'done'
              ? t('projectAssistant.parallelDone', 'Completed')
              : item.state === 'failed'
                ? teamWorkLabel('failed')
                : failed
                  ? t('projectAssistant.parallelStopped', 'Unfinished')
                  : item.state === 'running'
                    ? teamWorkLabel('running')
                    : blocked
                      ? t('projectAssistant.parallelWaiting', 'Waiting for prerequisites')
                      : teamWorkLabel('queued')
          return (
            <li key={`${run.runId}:section-${i + 1}`}>
              <p className="flex flex-wrap items-center gap-2">
                <span>
                  #{i + 1} · {executionAgentNames[agent]}
                </span>
                {!!dependsOn.length && (
                  <span className="text-xs text-muted-foreground">
                    ← {dependsOn.map((n) => `#${n + 1}`).join(', ')}
                  </span>
                )}
                <span
                  className={
                    item.state === 'failed'
                      ? 'text-xs text-destructive'
                      : 'text-xs text-muted-foreground'
                  }
                >
                  {status}
                </span>
              </p>
              {criteria && (
                <p className="break-words text-xs text-muted-foreground">{criteria[i]}</p>
              )}
              {item.state === 'failed' && <p className="text-xs text-destructive">{item.reason}</p>}
              {item.state === 'done' && run.phase !== 'submitted' && (
                <details>
                  <summary className="cursor-pointer text-xs">
                    {t('projectAssistant.parallelSection', 'Read section')}
                  </summary>
                  <p className="whitespace-pre-wrap break-words">{item.text}</p>
                </details>
              )}
            </li>
          )
        })}
      </ol>
      {run.phase === 'running' && progress.every((p) => p.state === 'done') && (
        <p>
          {t('projectAssistant.parallelMerging', 'Combining sections and reviewing the document…')}
        </p>
      )}
      {plan.retryOf && (
        <p className="break-all text-xs text-muted-foreground">
          {t('projectAssistant.parallelSource', 'Retry of {{run}}', { run: plan.retryOf })}
        </p>
      )}
    </div>
  )
}
