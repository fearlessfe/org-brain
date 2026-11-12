import { describe, expect, it } from 'vitest'
import { OperationSchemas } from './index.js'
const conversationId = '11111111-1111-4111-8111-111111111111'
describe('message page direction compatibility', () => {
  it('keeps old inputs unchanged while accepting an optional latest request', () => {
    const schema = OperationSchemas.listMessages.input
    expect(schema.parse({ conversationId })).toEqual({ conversationId, limit: 50 })
    expect(schema.parse({ conversationId, direction: 'latest', limit: 100 })).toEqual({
      conversationId,
      direction: 'latest',
      limit: 100
    })
    expect(schema.safeParse({ conversationId, direction: 'newest' }).success).toBe(false)
  })
})
