import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { OperationOutput } from '@orca-cloud/project-assistant-contract'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { SubmittedDeliverables } from './PlanDeliverables'
import { AssistantSourceButton } from './AssistantContext'
import { DeliverableText } from './PlanDeliverable'
import { planWorkLabel } from './plan-work-labels'

export function PlanWorkActivity({
  event,
  store,
  state
}: {
  event: OperationOutput<'getPlanWork'>['events'][number]
  store: ProjectAssistantStore
  state: AssistantState
}) {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const a = event.action
  return (
    <li className="space-y-1 border-t border-border py-2">
      <p>
        {planWorkLabel(a.kind)} ·{' '}
        {t('projectAssistant.versionTag', 'v{{version}}', { version: event.version })} ·{' '}
        {new Date(event.at).toLocaleString(intlLocale)}
      </p>
      {event.executionContextVersion !== null && (
        <p>
          {planWorkLabel('context')} v{event.executionContextVersion}
        </p>
      )}
      {'reason' in a && <p>{a.reason}</p>}
      {a.kind === 'approve' && (
        <ol>
          {a.criteria.map((c, i) => (
            <li key={c}>
              {i + 1}. {c}
            </li>
          ))}
        </ol>
      )}
      {a.kind === 'submit' && (
        <>
          <p className="whitespace-pre-wrap break-words">
            #{event.revision} · <DeliverableText text={a.artifact} />
          </p>
          <p className="whitespace-pre-wrap break-words">
            <DeliverableText text={a.evidence} />
          </p>
          {a.deliverables && (
            <SubmittedDeliverables items={a.deliverables} state={state} store={store} />
          )}
        </>
      )}
      {a.kind === 'inspect' && (
        <ol>
          {a.checks.map((c) => (
            <li key={c.criterion}>
              #{a.submission} · {c.criterion} · {planWorkLabel(c.passed ? 'pass' : 'fail')} ·{' '}
              {c.note}
            </li>
          ))}
        </ol>
      )}
      {a.kind === 'self-review' && (
        <>
          <p>
            {planWorkLabel('self')} · {planWorkLabel(a.dimension)} · {planWorkLabel(a.grade)}
          </p>
          <AssistantSourceButton
            source={{ kind: 'message', messageId: a.messageId }}
            store={store}
          />
        </>
      )}
    </li>
  )
}
