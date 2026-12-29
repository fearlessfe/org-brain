import { assistantErrorMessages } from './assistant-error-messages'
import type {
  ContextSource,
  Message,
  OperationOutput,
  PlanVersion,
  Result
} from '@orca-cloud/project-assistant-contract'
import type { AssistantRuntime } from './assistant-runtime'

export function createSourceReader(runtime: AssistantRuntime) {
  return (source: ContextSource) => {
    const projectId = runtime.get().projectId
    if (!projectId || source.kind === 'manual') {
      return Promise.resolve()
    }
    runtime.set({ source: { kind: 'loading' } })
    const valid = runtime.capture('evidence')
    return runtime.read<Message | PlanVersion>(
      'source',
      async () => {
        if (source.kind === 'plan') {
          return runtime.bridge.getPlanVersion({ planId: source.planId, version: source.version })
        }
        const message = await runtime.bridge.getMessage({ messageId: source.messageId })
        if (message.kind === 'ok' || message.error.code !== 'unsupported-capability') {
          return message
        }
        const loaded = runtime.get().messages
        const found =
          loaded.kind === 'ready'
            ? loaded.value.items.find((item) => item.id === source.messageId)
            : undefined
        if (found) {
          return { kind: 'ok', value: found }
        }
        let conversationCursor: string | undefined
        let requests = 0
        do {
          const conversations = await runtime.bridge.listConversations({
            projectId,
            limit: 100,
            cursor: conversationCursor
          })
          if (conversations.kind === 'error') {
            return conversations
          }
          requests++
          for (const conversation of conversations.value.items) {
            let messageCursor: string | undefined
            do {
              if (!valid() || runtime.get().source.kind === 'idle' || requests >= 100) {
                return sourceUnavailable()
              }
              const messages: Result<OperationOutput<'listMessages'>> =
                await runtime.bridge.listMessages({
                  conversationId: conversation.id,
                  limit: 100,
                  cursor: messageCursor
                })
              if (messages.kind === 'error') {
                return messages
              }
              requests++
              const message = messages.value.items.find((item) => item.id === source.messageId)
              if (message) {
                return { kind: 'ok', value: message }
              }
              messageCursor = messages.value.nextCursor ?? undefined
            } while (messageCursor)
          }
          conversationCursor = conversations.value.nextCursor ?? undefined
        } while (conversationCursor && requests < 100 && valid())
        return sourceUnavailable()
      },
      (source) => runtime.set({ source })
    )
  }
}
function sourceUnavailable(): Result<never> {
  return {
    kind: 'error',
    error: {
      code: 'not-found',
      message: assistantErrorMessages.sourceNotFoundInHistory,
      retryable: false
    }
  }
}
