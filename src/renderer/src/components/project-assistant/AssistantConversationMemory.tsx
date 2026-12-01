import {
  ConversationCheckpointSchema,
  type MessageId,
  type Snapshot
} from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'

function snapshotCheckpoint(snapshot: Snapshot) {
  try {
    const data: unknown = JSON.parse(snapshot.input.messages[0]?.content ?? '')
    if (typeof data !== 'object' || data === null || !('conversationCheckpoint' in data)) {
      return null
    }
    const parsed = ConversationCheckpointSchema.safeParse(data.conversationCheckpoint)
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function AssistantConversationMemory({
  snapshot,
  store
}: {
  snapshot: Snapshot
  store: ProjectAssistantStore
}) {
  const t = useTranslate()
  const checkpoint = snapshotCheckpoint(snapshot)
  const discussion = snapshot.memory.records.filter((record) =>
    record.sources.some((source) => 'kind' in source)
  )
  const sourceButton = (messageId: MessageId) => (
    <Button
      variant="link"
      size="sm"
      onClick={() => {
        store.closeSnapshot()
        void store.showSource({ kind: 'message', messageId })
      }}
    >
      {t('projectAssistant.viewMessageSource', 'View source message')}
    </Button>
  )
  const sections = checkpoint
    ? [
        { label: t('projectAssistant.goal', 'Goal'), items: checkpoint.content.goal },
        {
          label: t('projectAssistant.summaryProgress', 'Progress'),
          items: checkpoint.content.progress
        },
        {
          label: t('projectAssistant.summaryNext', 'Next steps'),
          items: checkpoint.content.next
        },
        {
          label: t('projectAssistant.openQuestion', 'Open question'),
          items: checkpoint.content.open
        }
      ]
    : []
  return (
    <div className="space-y-4">
      {checkpoint && (
        <section
          className="space-y-2"
          aria-label={t('projectAssistant.conversationSummary', 'Conversation summary')}
        >
          <h3 className="font-medium">
            {t('projectAssistant.conversationSummary', 'Conversation summary')}
          </h3>
          <p className="text-xs text-muted-foreground">
            {t(
              'projectAssistant.summaryCoverage',
              '{{count}} completed turns summarized, through source message {{sequence}}.',
              { count: checkpoint.coveredTurns, sequence: checkpoint.throughSequence }
            )}
          </p>
          <p className="text-xs text-muted-foreground">
            {t(
              'projectAssistant.summaryAuthority',
              'Derived task notes. Current saved context takes priority.'
            )}
          </p>
          {sections
            .filter((section) => section.items.length > 0)
            .map((section) => (
              <div key={section.label} className="space-y-1">
                <h4 className="text-xs text-muted-foreground">{section.label}</h4>
                {section.items.map((item) => (
                  <div key={JSON.stringify(item)} className="space-y-1">
                    <p>{item.text}</p>
                    {item.sources.map((source) => (
                      <div key={`${source.messageId}:${source.quote}`}>
                        <blockquote className="border-l border-border pl-3 text-xs text-muted-foreground">
                          {source.quote}
                        </blockquote>
                        {sourceButton(source.messageId)}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            ))}
          {checkpoint.content.facts.length > 0 && (
            <details>
              <summary className="cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {t('projectAssistant.summaryFacts', 'Key source quotations')}
              </summary>
              {checkpoint.content.facts.map((source) => (
                <div key={`${source.messageId}:${source.quote}`} className="space-y-1">
                  <blockquote className="border-l border-border pl-3 text-xs">
                    {source.quote}
                  </blockquote>
                  {sourceButton(source.messageId)}
                </div>
              ))}
            </details>
          )}
        </section>
      )}
      {discussion.length > 0 && (
        <details>
          <summary className="cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {t('projectAssistant.discussionSources', 'Recalled discussion sources')}
          </summary>
          <div className="space-y-3">
            {discussion.map((record) => (
              <div key={record.recordId} className="space-y-1">
                <blockquote className="border-l border-border pl-3 text-xs">
                  {record.text}
                </blockquote>
                {record.sources.map(
                  (source) =>
                    'kind' in source && (
                      <div key={`${source.messageId}:${source.start}`}>
                        <p className="text-xs text-muted-foreground">
                          {t(
                            'projectAssistant.discussionContextVersion',
                            'Discussion from context version {{version}}',
                            { version: source.contextVersion }
                          )}
                        </p>
                        {sourceButton(source.messageId)}
                      </div>
                    )
                )}
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  )
}
