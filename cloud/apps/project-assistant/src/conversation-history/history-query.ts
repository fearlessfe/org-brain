import type { MemoryRecall, Message } from '@orca-cloud/project-assistant-contract'
import type { ConversationCheckpoint } from './checkpoint-contract.js'

export function conversationRecallQuery(input: {
  question: string
  checkpoint?: ConversationCheckpoint | null
  history: Message[]
}) {
  const task = input.checkpoint
    ? [
        ...input.checkpoint.content.goal,
        ...input.checkpoint.content.next,
        ...input.checkpoint.content.open
      ]
        .map((item) => item.text)
        .join('\n')
        .slice(0, 512)
    : ''
  const recent = input.history
    .filter((m) => m.author.kind === 'user')
    .slice(-3)
    .map((m) => m.text.slice(0, 128))
    .join('\n')
  const question = input.question.trim()
  // Reserve space for the current task and recent user requirements within the remote query limit.
  const parts = task || recent ? [question.slice(0, 1100), task, recent] : [question.slice(0, 2048)]
  return parts.filter(Boolean).join('\n').slice(0, 2048)
}

export function excludeRecentMemory(memory: MemoryRecall, history: Message[]): MemoryRecall {
  if (memory.kind === 'degraded') return memory
  const recent = new Set(history.map((m) => m.id))
  const sources = new Set<string>()
  return {
    ...memory,
    records: memory.records.filter((record) => {
      if (record.sources.every((source) => 'kind' in source && recent.has(source.messageId)))
        return false
      const key = JSON.stringify(record.sources)
      if (sources.has(key)) return false
      sources.add(key)
      return true
    })
  }
}

export function combineHistoryRecall(current: MemoryRecall, history: MemoryRecall): MemoryRecall {
  if (history.kind === 'degraded') return history
  if (current.kind === 'degraded') return history
  const seen = new Set<string>()
  return {
    ...history,
    records: [...current.records, ...history.records]
      .filter((record) => {
        const key = JSON.stringify(
          record.sources.map((source) =>
            'kind' in source
              ? { messageId: source.messageId, start: source.start, end: source.end }
              : source
          )
        )
        if (seen.has(key)) return false
        seen.add(key)
        return true
      })
      .slice(0, 20)
  }
}
