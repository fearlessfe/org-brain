import { describe, expect, it } from 'vitest'
import { checkCheckpointContent } from './checkpoint-contract.js'
import { message } from '../conversation-agent/model-fixture.test-support.js'
const previous = {
  goal: [],
  progress: [],
  next: [],
  open: [],
  facts: [{ messageId: message().id, quote: 'The budget changed from 731 to 915.' }]
}
describe('inherited checkpoint quotations', () => {
  it('permits a shorter exact excerpt while retaining its original message identity', () => {
    const content = { ...previous, facts: [{ messageId: message().id, quote: '731 to 915' }] }
    expect(checkCheckpointContent(content, previous, [])).toEqual(content)
  })
  it('rejects rewritten numbers, invented identities, and stitched quotations', () => {
    for (const source of [
      { messageId: message().id, quote: '731 to 999' },
      { messageId: crypto.randomUUID(), quote: '731 to 915' },
      { messageId: message().id, quote: 'The budget 915.' }
    ])
      expect(() => checkCheckpointContent({ ...previous, facts: [source] }, previous, [])).toThrow(
        'source does not match'
      )
  })
})
