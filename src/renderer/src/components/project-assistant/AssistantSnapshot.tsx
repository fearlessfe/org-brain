import type { Snapshot } from '@orca-cloud/project-assistant-contract'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import type { Resource } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantResource } from './AssistantFeedback'
import { AssistantConversationMemory } from './AssistantConversationMemory'

export function AssistantSnapshot({
  store,
  resource
}: {
  store: ProjectAssistantStore
  resource: Resource<Snapshot>
}) {
  return (
    <Dialog
      open={resource.kind !== 'idle'}
      onOpenChange={(open) => {
        if (!open) {
          store.closeSnapshot()
        }
      }}
    >
      <DialogContent>
        <div className="max-h-[80vh] space-y-4 overflow-y-auto scrollbar-sleek">
          <DialogHeader>
            <DialogTitle>
              {translate('projectAssistant.generationInput', 'Generation input')}
            </DialogTitle>
            <DialogDescription>
              {translate(
                'projectAssistant.generationInputDescription',
                'The saved input used for this generation, including context version and recalled memory status.'
              )}
            </DialogDescription>
          </DialogHeader>
          <AssistantResource resource={resource}>
            {(snapshot) => (
              <div className="space-y-4 text-sm">
                <dl className="space-y-2">
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      {translate('projectAssistant.model', 'Model')}
                    </dt>
                    <dd>{snapshot.input.model}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      {translate('projectAssistant.context', 'Context')}
                    </dt>
                    <dd>v{snapshot.context.version}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      {translate('projectAssistant.inputTokens', 'Counted input tokens')}
                    </dt>
                    <dd>{snapshot.budget.countedInputTokens}</dd>
                  </div>
                </dl>
                <p>
                  {snapshot.memory.kind === 'degraded'
                    ? translate(
                        'projectAssistant.memoryDegraded',
                        'Additional memory was unavailable or could not be verified. Saved workspace context remains in this input.'
                      )
                    : snapshot.memory.mode === 'keyword'
                      ? translate(
                          'projectAssistant.keywordMemory',
                          'Additional memory uses keyword matching, not semantic recall.'
                        )
                      : translate(
                          'projectAssistant.semanticMemory',
                          'Additional memory uses semantic recall.'
                        )}
                </p>
                <AssistantConversationMemory snapshot={snapshot} store={store} />
                <details>
                  <summary className="cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    {translate('projectAssistant.systemInput', 'System input')}
                  </summary>
                  <pre className="whitespace-pre-wrap text-xs">{snapshot.input.system}</pre>
                </details>
                <pre className="whitespace-pre-wrap text-sm">
                  {snapshot.input.messages
                    .map((message) => `${message.role}\n${message.content}`)
                    .join('\n\n')}
                </pre>
              </div>
            )}
          </AssistantResource>
        </div>
      </DialogContent>
    </Dialog>
  )
}
