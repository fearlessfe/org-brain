import { useEffect, useState } from 'react'
import type {
  OperationOutput,
  PlanVersion,
  WorkAction,
  DeliverableSubmission
} from '@orca-cloud/project-assistant-contract'
import type { ConnectionCopyResult } from '@/store/project-assistant/connection-clipboard'
import { ConnectionCopyFeedback } from './ConnectionCopyFeedback'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { PlanDeliverables } from './PlanDeliverables'
import { DeliveryInspectionDialog } from './DeliveryInspectionDialog'
import { PublishedDeliverablePicker } from './PublishedDeliverablePicker'
import { WorkTextField as Field, WorkChoice as Choice } from './PlanWorkFields'
import { planWorkLabel } from './plan-work-labels'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantResource } from './AssistantFeedback'
import { PlanExecution } from './PlanExecution'
import { PlanContributions } from './PlanContributions'
import { PlanReviewRequest } from './PlanReviewRequest'
import { TeamMembership, actorLabel } from './TeamMembership'
import { PlanWorkActivity } from './PlanWorkActivity'

type Work = OperationOutput<'getPlanWork'>
type Review = Extract<WorkAction, { kind: 'self-review' }>
type Props = {
  version: PlanVersion
  active: boolean
  historical: boolean
  state: AssistantState
  store: ProjectAssistantStore
  readOnly: boolean
}
export function AssistantPlanWork(props: Props) {
  const { store, state, version } = props
  useEffect(() => {
    void store.loadPlanWork()
    void store.loadReviews()
    void store.loadDeliverables(version.planId)
  }, [store, version.planId, version.version, state.planSelection?.version])
  const work = state.planWork
  if (work.kind === 'error' && ['unsupported-capability', 'not-found'].includes(work.error.code)) {
    return null
  }
  return (
    <AssistantResource resource={work} retry={() => void store.loadPlanWork()}>
      {(data) =>
        data.planId === version.planId && <WorkForm key={version.planId} {...props} data={data} />
      }
    </AssistantResource>
  )
}
function WorkForm({
  store,
  state,
  version,
  historical,
  readOnly,
  data,
  active
}: Props & { data: Work }) {
  const t = useTranslate()
  const [connection, setConnection] = useState<{
    revision: number
    result: ConnectionCopyResult
  } | null>(null)
  const [reason, setReason] = useState('')
  const [criteria, setCriteria] = useState('')
  const [artifact, setArtifact] = useState('')
  const [deliverables, setDeliverables] = useState<DeliverableSubmission[]>([])
  const [evidence, setEvidence] = useState('')
  const [source, setSource] = useState('')
  const [dimension, setDimension] = useState<Review['dimension']>('risk')
  const [grade, setGrade] = useState<Review['grade']>('insufficient')
  const [reviewReason, setReviewReason] = useState('')
  const disabled = readOnly || state.pending !== null
  const act = (action: WorkAction) => store.updatePlanWork(version, data.revision, action)
  const lines = criteria
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  const session = state.session.kind === 'ready' ? state.session.value : null
  const reviews =
    state.contributionReview.kind === 'ready' &&
    state.contributionReview.value.planId === version.planId &&
    state.contributionReview.value.selectedVersion === state.planSelection?.version
      ? state.contributionReview.value
      : null
  const legacyReview =
    state.contributionReview.kind === 'error' &&
    ['unsupported-capability', 'not-found'].includes(state.contributionReview.error.code)
  const user = session?.kind === 'signed-in' ? session.subject : null
  const owner = user === state.selectedProject?.owner
  const executor = owner || user === reviews?.executor
  const reviewer = owner || user === reviews?.reviewer
  const messages =
    state.messages.kind === 'ready'
      ? state.messages.value.items.filter(
          (m) =>
            m.author.kind === 'user' &&
            session?.kind === 'signed-in' &&
            m.author.subject === session.subject
        )
      : []
  const message = messages.find((m) => m.id === source)
  const current = data.version === version.version
  const canReview =
    reviewer &&
    !historical &&
    data.stage !== 'accepted' &&
    (!data.taskId ||
      version.version > data.version ||
      data.stage === 'deferred' ||
      data.stage === 'changes-requested')
  const button = (kind: 'start' | 'create-task') => (
    <Button size="sm" disabled={disabled} onClick={() => void act({ kind })}>
      {planWorkLabel(kind)}
    </Button>
  )
  return (
    <section className="space-y-3 rounded-md border border-border p-3 text-sm">
      <h3 className="font-medium">{planWorkLabel('heading')}</h3>
      <p>
        {planWorkLabel(data.stage)}{' '}
        {data.version > 0 && (
          <>· {t('projectAssistant.versionTag', 'v{{version}}', { version: data.version })}</>
        )}{' '}
        {data.taskId && (
          <>
            · {planWorkLabel('task')} {data.taskId}
          </>
        )}
      </p>
      {executor &&
        !historical &&
        !readOnly &&
        reviews &&
        state.workCapabilities.kind === 'ready' &&
        state.workCapabilities.value.workActivity &&
        data.stage !== 'accepted' &&
        (version.version > data.version ||
          ['discussion', 'deferred', 'changes-requested'].includes(data.stage)) && (
          <PlanReviewRequest
            key={`${version.version}-${reviews.reviewer}`}
            store={store}
            planId={version.planId}
            version={version.version}
            revision={data.revision}
            workRevision={state.workRevision}
            reviewer={reviews.reviewer}
            name={actorLabel(reviews.reviewer, state)}
            disabled={disabled}
          />
        )}
      {canReview && (
        <>
          <Field title={planWorkLabel('reason')} value={reason} set={setReason} />
          <Field title={planWorkLabel('criteria')} value={criteria} set={setCriteria} />
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={
                disabled ||
                !reason.trim() ||
                !lines.length ||
                lines.length > 20 ||
                new Set(lines).size !== lines.length ||
                lines.some((c) => c.length > 500)
              }
              onClick={async () => {
                if (await act({ kind: 'approve', reason, criteria: lines })) {
                  setReason('')
                  setCriteria('')
                }
              }}
            >
              {planWorkLabel('approve')}
            </Button>
            {(['defer', 'request-changes'] as const).map((kind) => (
              <Button
                key={kind}
                variant="outline"
                size="sm"
                disabled={disabled || !reason.trim()}
                onClick={async () => {
                  if (await act({ kind, reason })) {
                    setReason('')
                    setCriteria('')
                  }
                }}
              >
                {planWorkLabel(kind)}
              </Button>
            ))}
          </div>
        </>
      )}
      {reviews && (
        <TeamMembership state={state} store={store} data={reviews} planId={version.planId} />
      )}
      {current && executor && data.stage === 'approved' && !historical && button('create-task')}
      {current &&
        executor &&
        (data.stage === 'ready' || data.stage === 'rework') &&
        button('start')}
      {(current || (!data.taskId && !historical)) && (owner || executor || reviewer) && (
        <PlanExecution
          state={state}
          store={store}
          version={version}
          work={data}
          canDispatch={executor && !readOnly}
          active={active}
        />
      )}
      {current && executor && data.stage === 'in-progress' && (
        <>
          <Button
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={async () => {
              setConnection(null)
              const result = await store.copyExecutionConnection(version, data.revision)
              if (result) {
                setConnection({ revision: data.revision, result })
              }
            }}
          >
            {planWorkLabel('connect')}
          </Button>
          <p>{planWorkLabel('connectInstructions')}</p>
          {connection?.revision === data.revision && (
            <ConnectionCopyFeedback
              result={connection.result}
              message={planWorkLabel('copied')}
              dismiss={() => setConnection(null)}
            />
          )}
          <PlanDeliverables
            planId={version.planId}
            state={state}
            store={store}
            readOnly={readOnly}
            selected={deliverables}
            change={setDeliverables}
          />
          <Field title={planWorkLabel('artifact')} value={artifact} set={setArtifact} />
          <PublishedDeliverablePicker value={artifact} change={setArtifact} disabled={disabled} />
          <Field title={planWorkLabel('evidence')} value={evidence} set={setEvidence} />
          <Button
            size="sm"
            disabled={disabled || !artifact.trim() || !evidence.trim()}
            onClick={async () => {
              if (
                await act({
                  kind: 'submit',
                  artifact,
                  evidence,
                  ...(deliverables.length ? { deliverables } : {})
                })
              ) {
                setArtifact('')
                setDeliverables([])
                setEvidence('')
              }
            }}
          >
            {planWorkLabel('submit')}
          </Button>
        </>
      )}
      {current && reviewer && data.stage === 'submitted' && data.submission !== null && (
        <DeliveryInspectionDialog
          key={data.submission}
          version={version}
          criteria={data.criteria}
          events={data.events}
          state={state}
          store={store}
          submission={data.submission}
          act={act}
          disabled={disabled}
        />
      )}
      {reviews ? (
        <PlanContributions data={reviews} version={version} state={state} store={store} />
      ) : legacyReview ? (
        <details>
          <summary>{planWorkLabel('self-review')}</summary>
          <div className="space-y-2 py-2">
            <Choice
              title={planWorkLabel('source')}
              value={source}
              change={setSource}
              options={messages.map((m) => ({ value: m.id, label: m.text.slice(0, 160) }))}
            />
            {state.messages.kind === 'ready' && state.messages.value.nextCursor && (
              <Button variant="outline" size="sm" onClick={() => void store.loadMessages(true)}>
                {planWorkLabel('older')}
              </Button>
            )}
            <Choice
              title={planWorkLabel('dimension')}
              value={dimension}
              options={(['risk', 'decision'] as const).map((value) => ({
                value,
                label: planWorkLabel(value)
              }))}
              change={(v) => {
                if (v === 'risk' || v === 'decision') {
                  setDimension(v)
                }
              }}
            />
            <Choice
              title={planWorkLabel('grade')}
              value={grade}
              options={(['needs-improvement', 'meets', 'exceeds', 'insufficient'] as const).map(
                (value) => ({ value, label: planWorkLabel(value) })
              )}
              change={(v) => {
                if (
                  v === 'needs-improvement' ||
                  v === 'meets' ||
                  v === 'exceeds' ||
                  v === 'insufficient'
                ) {
                  setGrade(v)
                }
              }}
            />
            <Field title={planWorkLabel('reason')} value={reviewReason} set={setReviewReason} />
            <Button
              size="sm"
              disabled={disabled || !message || !reviewReason.trim()}
              onClick={async () => {
                if (
                  message &&
                  (await act({
                    kind: 'self-review',
                    reason: reviewReason,
                    messageId: message.id,
                    dimension,
                    grade
                  }))
                ) {
                  setReviewReason('')
                }
              }}
            >
              {planWorkLabel('self')}
            </Button>
          </div>
        </details>
      ) : (
        <AssistantResource
          resource={state.contributionReview}
          retry={() => void store.loadReviews()}
        >
          {() => null}
        </AssistantResource>
      )}
      <h4>{planWorkLabel('history')}</h4>
      <ol>
        {data.events.map((event) => (
          <PlanWorkActivity key={event.revision} event={event} store={store} state={state} />
        ))}
      </ol>
      {data.nextBefore !== null && (
        <Button variant="outline" size="sm" onClick={() => void store.loadPlanWork(true)}>
          {planWorkLabel('more')}
        </Button>
      )}
    </section>
  )
}
