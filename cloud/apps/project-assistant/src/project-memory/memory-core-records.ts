import type { MemoryRecord } from '@orca-cloud/project-assistant-contract'
import type { MemoryScope } from '../ports/memory.js'
import {
  MemoryCorePageSchema,
  MemoryEnvelopeSchema,
  memoryCoreScope,
  memoryCoreSession,
  sourceBelongsToScope,
  type MemoryCoreMessage,
  type ValidMemoryCoreConfig
} from './memory-core-contract.js'
import { MemoryCoreFailure, type MemoryCoreHttp } from './memory-core-http.js'
import { requireIndexedRecords } from './memory-core-semantic-proof.js'

export function decodeMemoryRecord(
  message: MemoryCoreMessage,
  scope: MemoryScope,
  config: ValidMemoryCoreConfig
) {
  let content: unknown
  try {
    content = JSON.parse(message.content)
  } catch {
    throw new MemoryCoreFailure('invalid-source')
  }
  const parsed = MemoryEnvelopeSchema.safeParse(content)
  if (!parsed.success) throw new MemoryCoreFailure('invalid-source')
  const envelope = parsed.data
  if (
    envelope.scope.subject !== scope.subject ||
    envelope.scope.projectId !== scope.projectId ||
    !envelope.record.sources.every((source) => sourceBelongsToScope(source, scope))
  ) {
    throw new MemoryCoreFailure('invalid-source')
  }
  const wireScope = memoryCoreScope(config, scope)
  if (
    (message.team_id !== undefined && message.team_id !== wireScope.team_id) ||
    (message.user_id !== undefined && message.user_id !== wireScope.user_id) ||
    (message.agent_id !== undefined && message.agent_id !== wireScope.agent_id) ||
    (message.session_id !== undefined && message.session_id !== memoryCoreSession(envelope))
  ) {
    throw new MemoryCoreFailure('invalid-source')
  }
  const record: MemoryRecord = { ...envelope.record, recordId: message.id }
  return { envelope, record }
}

export async function readMemoryInventory(input: {
  config: ValidMemoryCoreConfig
  request: MemoryCoreHttp
  scope: MemoryScope
  signal: AbortSignal
  sessionId?: string
  requireSemanticIndex?: boolean
}) {
  const { config, request, scope, signal, sessionId } = input
  const wireScope = memoryCoreScope(config, scope)
  const records: Array<{
    message: MemoryCoreMessage
    decoded: ReturnType<typeof decodeMemoryRecord>
  }> = []
  for (let offset = 0; offset < config.maxScanRecords; offset += 100) {
    const limit = Math.min(100, config.maxScanRecords - offset)
    const result = MemoryCorePageSchema.safeParse(
      await request(
        '/v3/conversation/query',
        {
          ...wireScope,
          ...(input.requireSemanticIndex ? { orca_semantic_v1: true } : {}),
          ...(sessionId === undefined ? {} : { session_id: sessionId }),
          limit,
          offset
        },
        signal
      )
    )
    if (!result.success) throw new MemoryCoreFailure('invalid-source')
    if (input.requireSemanticIndex)
      requireIndexedRecords(
        result.data.orca_semantic_v1,
        result.data.messages.map((message) => message.id)
      )
    if (
      result.data.messages.length > limit ||
      result.data.total < records.length + result.data.messages.length
    )
      throw new MemoryCoreFailure('unavailable')
    if (result.data.total > config.maxScanRecords) throw new MemoryCoreFailure('unsupported')
    for (const message of result.data.messages) {
      const decoded = decodeMemoryRecord(message, scope, config)
      if (
        message.team_id !== wireScope.team_id ||
        message.user_id !== wireScope.user_id ||
        message.agent_id !== wireScope.agent_id ||
        message.session_id !== memoryCoreSession(decoded.envelope) ||
        (sessionId !== undefined && message.session_id !== sessionId)
      )
        throw new MemoryCoreFailure('invalid-source')
      if (records.some((item) => item.message.id === message.id))
        throw new MemoryCoreFailure('unavailable')
      records.push({ message, decoded })
    }
    if (records.length >= result.data.total) return records
    if (result.data.messages.length < limit) throw new MemoryCoreFailure('unavailable')
  }
  throw new MemoryCoreFailure('unsupported')
}
