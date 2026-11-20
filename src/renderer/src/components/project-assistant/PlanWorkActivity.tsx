import type { OperationOutput } from '@orca-cloud/project-assistant-contract'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantSourceButton } from './AssistantContext'
import { planWorkLabel as t } from './plan-work-labels'

export function PlanWorkActivity({
  event,
  store
}: {
  event: OperationOutput<'getPlanWork'>['events'][number]
  store: ProjectAssistantStore
}) {
  const a = event.action
  return (
    <li className="space-y-1 border-t border-border py-2">
      <p>
        {t(a.kind)} · v{event.version} · {new Date(event.at).toLocaleString()}
      </p>
      {event.executionContextVersion !== null && (
        <p>
          {t('context')} v{event.executionContextVersion}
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
          <p>
            #{event.revision} · {a.artifact}
          </p>
          <p>{a.evidence}</p>
        </>
      )}
      {a.kind === 'inspect' && (
        <ol>
          {a.checks.map((c) => (
            <li key={c.criterion}>
              #{a.submission} · {c.criterion} · {t(c.passed ? 'pass' : 'fail')} · {c.note}
            </li>
          ))}
        </ol>
      )}
      {a.kind === 'self-review' && (
        <>
          <p>
            {t('self')} · {t(a.dimension)} · {t(a.grade)}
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
