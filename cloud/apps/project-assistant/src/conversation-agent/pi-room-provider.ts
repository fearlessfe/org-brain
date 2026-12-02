import { createModels, createProvider } from '@earendil-works/pi-ai/models'
import type { AssistantMessage, Model, ProviderStreams, TextContent } from '@earendil-works/pi-ai'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import type { Snapshot } from '@orca-cloud/project-assistant-contract'
import type { ModelStreamEvent } from '../ports/model.js'

export const roomModel = { provider: 'orca-room', modelId: 'authorized-snapshot' }

export function createRoomModels(
  snapshot: Snapshot,
  input: string,
  answer: (signal?: AbortSignal) => AsyncIterable<ModelStreamEvent>
) {
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  const model: Model<string> = {
    api: roomModel.provider,
    provider: roomModel.provider,
    id: roomModel.modelId,
    name: snapshot.input.model,
    baseUrl: '',
    reasoning: false,
    input: ['text'],
    contextWindow: snapshot.budget.inputTokens + snapshot.input.maxOutputTokens,
    maxTokens: snapshot.input.maxOutputTokens,
    cost
  }
  const pending = new Set<Promise<void>>()
  const stream: ProviderStreams['stream'] = (_model, transcript, options) => {
    const events = createAssistantMessageEventStream()
    const block: TextContent = { type: 'text', text: '' }
    const message: AssistantMessage = {
      role: 'assistant',
      content: [block],
      api: model.api,
      provider: model.provider,
      model: model.id,
      responseModel: snapshot.input.model,
      timestamp: Date.now(),
      usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } },
      stopReason: 'stop'
    }
    async function generate() {
      // A reopened room can still contain an abandoned run belonging to another participant.
      const last = transcript.messages.findLast((entry) => entry.role === 'user')
      const content = last?.content
      if (
        content !== input &&
        !(
          Array.isArray(content) &&
          content.length === 1 &&
          content[0]?.type === 'text' &&
          content[0].text === input
        )
      )
        throw new Error('Room attempt mismatch')
      events.push({ type: 'start', partial: message })
      events.push({ type: 'text_start', contentIndex: 0, partial: message })
      for await (const event of answer(options?.signal)) {
        if (event.kind === 'delta') {
          block.text += event.text
          events.push({ type: 'text_delta', contentIndex: 0, delta: event.text, partial: message })
        } else if (event.kind === 'finished') {
          message.usage.input = event.usage.inputTokens
          message.usage.output = event.usage.outputTokens
          message.usage.totalTokens = event.usage.inputTokens + event.usage.outputTokens
          message.stopReason = event.reason === 'complete' ? 'stop' : 'length'
          events.push({ type: 'text_end', contentIndex: 0, content: block.text, partial: message })
          events.push({ type: 'done', reason: message.stopReason, message })
          return
        } else if (event.kind === 'error') break
      }
      throw new Error('Room generation interrupted')
    }
    const task = generate().catch(() => {
      message.stopReason = options?.signal?.aborted ? 'aborted' : 'error'
      message.errorMessage = 'Room generation interrupted'
      events.push({ type: 'error', reason: message.stopReason, error: message })
    })
    pending.add(task)
    void task.then(() => pending.delete(task))
    return events
  }
  const models = createModels()
  models.setProvider(
    createProvider({
      id: model.provider,
      models: [model],
      auth: { apiKey: { name: 'Orca claim', resolve: async () => ({ auth: {} }) } },
      api: { stream, streamSimple: stream }
    })
  )
  return { models, drain: () => Promise.all(pending) }
}
