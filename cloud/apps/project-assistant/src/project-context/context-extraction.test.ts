import { describe, expect, it } from 'vitest'
import { context, message } from '../conversation-agent/model-fixture.test-support.js'
import { classifyContextExtraction } from './context-extraction.js'

function classify(text: string, fact = 'PostgreSQL') {
  const current = message(undefined, text)
  return classifyContextExtraction({
    context,
    message: current,
    extraction: {
      kind: 'patch',
      disposition: 'explicit',
      baseVersion: 0,
      mode: { kind: 'chat' },
      patch: [
        {
          kind: 'add',
          category: 'decision',
          text: fact,
          source: { kind: 'message', messageId: current.id }
        }
      ]
    }
  })
}
describe('P08 conservative automatic context intent', () => {
  it.each(['记住：PostgreSQL', '确定用 PostgreSQL', 'We decided to use PostgreSQL'])(
    'saves a grounded explicit decision: %s',
    (text) => expect(classify(text)).toMatchObject({ disposition: 'explicit' })
  )
  it.each([
    '也许确定用 PostgreSQL',
    '还不确定用 PostgreSQL',
    '不要记住 PostgreSQL',
    '考虑采用 PostgreSQL',
    '建议用 PostgreSQL',
    'Could we adopt PostgreSQL?',
    'PostgreSQL'
  ])('keeps uncertainty and suggestions pending: %s', (text) =>
    expect(classify(text)).toMatchObject({ disposition: 'proposal' })
  )
  it('does not automatically save an invented or paraphrased fact', () => {
    expect(classify('确定使用 SQLite')).toMatchObject({ disposition: 'proposal' })
  })
})
