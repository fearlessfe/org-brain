import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { MemoryScopeSchema } from '../ports/memory.js'
import { DiscussionMessageSchema, discussionMemoryRecords } from './discussion-memory-records.js'

describe('discussion quotations', () => {
  it.each(['普通讨论。'.repeat(2500), '\u0001\\"\n'.repeat(3000), '😀'.repeat(4097)])(
    'preserves complete text and exact sources within the selected backend capacity',
    (text) => {
      const scope = MemoryScopeSchema.parse({ subject: randomUUID(), projectId: randomUUID() })
      const message = DiscussionMessageSchema.parse({
        attemptId: randomUUID(),
        messageId: randomUUID(),
        conversationId: randomUUID(),
        turnId: randomUUID(),
        text,
        author: { kind: 'assistant', assistantId: 'project-assistant' }
      })
      const records = discussionMemoryRecords({
        scope,
        version: 0,
        message,
        fitsWrite: ({ record }) => record.text.length <= 1000
      })
      expect(records.length).toBeGreaterThan(1)
      expect(records.map((record) => record.text).join('')).toBe(text)
      let offset = 0
      for (const record of records) {
        const source = record.sources[0]
        expect(source.start).toBe(offset)
        expect(source.end).toBe(offset + record.text.length)
        expect(record.text.isWellFormed()).toBe(true)
        expect(source).toMatchObject({
          kind: 'discussion',
          messageId: message.messageId,
          author: message.author
        })
        expect(record.text.length).toBeLessThanOrEqual(1000)
        offset = source.end
      }
    }
  )

  it('stops when even one character cannot fit the backend', () => {
    const scope = MemoryScopeSchema.parse({ subject: randomUUID(), projectId: randomUUID() })
    const message = DiscussionMessageSchema.parse({
      attemptId: randomUUID(),
      messageId: randomUUID(),
      conversationId: randomUUID(),
      turnId: randomUUID(),
      text: '😀',
      author: { kind: 'assistant', assistantId: 'test' }
    })
    expect(() =>
      discussionMemoryRecords({ scope, version: 0, message, fitsWrite: () => false })
    ).toThrow('cannot fit')
  })
})
