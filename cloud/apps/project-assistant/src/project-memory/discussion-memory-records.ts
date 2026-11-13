import { randomUUID } from 'node:crypto'
import {
  AuthorSchema,
  AttemptIdSchema,
  ConversationIdSchema,
  MessageIdSchema,
  TurnIdSchema,
  DiscussionMemorySourceSchema,
  MemoryRecordSchema,
  RequestIdSchema
} from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'
import type { MemoryScope, MemoryBackend } from '../ports/memory.js'

export const DiscussionMessageSchema = z.object({
  attemptId: AttemptIdSchema,
  messageId: MessageIdSchema,
  conversationId: ConversationIdSchema,
  turnId: TurnIdSchema,
  text: z.string().min(1).max(128_000),
  author: AuthorSchema
})
const RecordSchema = MemoryRecordSchema.extend({ sources: z.tuple([DiscussionMemorySourceSchema]) })

export function discussionMemoryRecords(input: {
  scope: MemoryScope
  version: number
  message: z.infer<typeof DiscussionMessageSchema>
  fitsWrite: MemoryBackend['fitsWrite']
}) {
  const { message } = input
  const records: z.infer<typeof RecordSchema>[] = []
  for (let start = 0; start < message.text.length;) {
    const id = RequestIdSchema.parse(randomUUID())
    let end = Math.min(start + 4096, message.text.length)
    for (;;) {
      const last = message.text.charCodeAt(end - 1)
      if (end < message.text.length && last >= 0xd800 && last <= 0xdbff) end--
      if (end <= start) throw new Error('Memory backend cannot fit a discussion quotation')
      const record = RecordSchema.parse({
        recordId: id,
        text: message.text.slice(start, end),
        sources: [
          {
            kind: 'discussion',
            ...input.scope,
            contextVersion: input.version,
            attemptId: message.attemptId,
            messageId: message.messageId,
            conversationId: message.conversationId,
            turnId: message.turnId,
            author: message.author,
            start,
            end
          }
        ]
      })
      const write = {
        scope: input.scope,
        requestId: id,
        generation: input.version,
        record
      }
      if (input.fitsWrite(write)) {
        records.push(record)
        start = end
        break
      }
      end = start + Math.floor((end - start) / 2)
    }
  }
  return records
}
