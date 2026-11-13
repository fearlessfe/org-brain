import type { ContextProposal } from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { translate } from '@/i18n/i18n'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantEmpty, AssistantResource } from './AssistantFeedback'
import { AssistantSourceButton, contextCategory } from './AssistantContext'

export function AssistantProposals({
  store,
  state,
  readOnly
}: {
  store: ProjectAssistantStore
  state: AssistantState
  readOnly: boolean
}) {
  return (
    <section
      className="space-y-4"
      aria-label={translate('projectAssistant.proposals', 'Suggested context')}
    >
      <p className="text-sm text-muted-foreground">
        {translate(
          'projectAssistant.proposalExplanation',
          'Review each change before adding it to workspace context. Unaccepted suggestions are not saved facts.'
        )}
      </p>
      <AssistantResource
        resource={state.proposals}
        retry={() => {
          void store.loadProposals()
        }}
      >
        {(page) => (
          <>
            {page.items.length === 0 && (
              <AssistantEmpty>
                {translate('projectAssistant.noProposals', 'No context suggestions to review.')}
              </AssistantEmpty>
            )}
            <ul className="divide-y divide-border">
              {page.items.map((proposal) => (
                <li key={proposal.id} className="space-y-3 py-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline">{proposalStatus(proposal.status)}</Badge>
                    <span className="text-xs text-muted-foreground">
                      {translate('projectAssistant.contextVersion', 'Context version {{version}}', {
                        version: proposal.baseVersion
                      })}
                    </span>
                    <AssistantSourceButton
                      source={{ kind: 'message', messageId: proposal.messageId }}
                      store={store}
                    />
                  </div>
                  <ul className="space-y-2">
                    {proposal.patch.map((operation, index) => (
                      <li key={index} className="text-sm">
                        <p className="font-medium">
                          {operation.kind === 'add'
                            ? contextCategory(operation.category)
                            : operation.kind === 'remove'
                              ? translate('projectAssistant.removeContext', 'Remove context entry')
                              : translate(
                                  'projectAssistant.replaceContext',
                                  'Replace context entry'
                                )}
                        </p>
                        <p className="whitespace-pre-wrap">
                          {operation.kind === 'remove'
                            ? state.context.kind === 'ready'
                              ? (state.context.value.entries.find(
                                  (entry) => entry.id === operation.entryId
                                )?.text ?? operation.entryId)
                              : operation.entryId
                            : operation.text}
                        </p>
                      </li>
                    ))}
                  </ul>
                  {proposal.status === 'pending' && (
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        disabled={readOnly || state.pending !== null}
                        onClick={() => {
                          void store.resolveProposal(proposal, 'accept')
                        }}
                      >
                        {translate('projectAssistant.acceptContext', 'Accept into context')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={readOnly || state.pending !== null}
                        onClick={() => {
                          void store.resolveProposal(proposal, 'reject')
                        }}
                      >
                        {translate('projectAssistant.reject', 'Reject')}
                      </Button>
                    </div>
                  )}
                  {proposal.status === 'conflicted' && (
                    <p className="text-sm text-muted-foreground">
                      {translate(
                        'projectAssistant.proposalConflict',
                        'Context changed after this suggestion was created. Review and edit the current context instead.'
                      )}
                    </p>
                  )}
                </li>
              ))}
            </ul>
            {page.nextCursor && (
              <Button
                variant="ghost"
                onClick={() => {
                  void store.loadProposals(true)
                }}
              >
                {translate('projectAssistant.loadMore', 'Load more')}
              </Button>
            )}
          </>
        )}
      </AssistantResource>
    </section>
  )
}

function proposalStatus(status: ContextProposal['status']): string {
  switch (status) {
    case 'pending':
      return translate('projectAssistant.proposalPending', 'Pending review')
    case 'accepted':
      return translate('projectAssistant.proposalAccepted', 'Accepted into context')
    case 'rejected':
      return translate('projectAssistant.proposalRejected', 'Rejected')
    case 'conflicted':
      return translate('projectAssistant.proposalConflicted', 'Needs review')
  }
}
