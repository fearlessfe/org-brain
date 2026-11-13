import { describe, expect, it } from 'vitest'
import { context, message } from '../conversation-agent/model-fixture.test-support.js'
import { classifyContextExtraction } from './context-extraction.js'

function classify(text: string, fact: string | readonly string[] = 'PostgreSQL') {
  const current = message(undefined, text)
  const facts = typeof fact === 'string' ? [fact] : fact
  return classifyContextExtraction({
    context,
    message: current,
    extraction: {
      kind: 'patch',
      disposition: 'explicit',
      baseVersion: 0,
      mode: { kind: 'chat' },
      patch: facts.map((text) => ({
        kind: 'add',
        category: 'decision',
        text,
        source: { kind: 'message', messageId: current.id }
      }))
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
  it.each([
    '确定用 PostgreSQL。未确定的业务功能只列为待确认问题。',
    'We decided to use PostgreSQL. Maybe add a mobile app later.',
    '也许以后做移动端。确定用 PostgreSQL。'
  ])('keeps independent uncertainty separate from a confirmed fact: %s', (text) => {
    expect(classify(text)).toMatchObject({ disposition: 'explicit' })
  })
  it.each([
    '确定使用 SQLite。PostgreSQL 也许更好。',
    '确定用 PostgreSQL。以上只是建议。',
    '确定用 PostgreSQL。这些决定还不确定。',
    '确定用 PostgreSQL。不要保存。',
    'We decided to use PostgreSQL. This is only a suggestion.',
    'We decided to use PostgreSQL. Do not remember this.',
    '假设我们继续讨论。确定用 PostgreSQL。',
    '确定用 PostgreSQL。也许 PostgreSQL 不适合。'
  ])('does not transfer confirmation across facts or override a withdrawal: %s', (text) => {
    expect(classify(text)).toMatchObject({ disposition: 'proposal' })
  })
  it('handles a quoted replacement and unrelated open questions in the same request', () => {
    const fact =
      '项目代号为晨星网页，首版仅提供在线 Web 网页，通过浏览器访问，不提供桌面安装包，也不支持离线。'
    expect(
      classify(
        `确定修改：请把背景替换为“${fact}”。这已经决定，请先保存。未确定的业务功能只列为待确认问题。`,
        fact
      )
    ).toMatchObject({ disposition: 'explicit' })
  })
  it('does not authorize a tentative fact by combining it with a confirmed patch', () => {
    expect(classify('确定用 PostgreSQL。也许使用 Redis。', ['PostgreSQL', 'Redis'])).toMatchObject({
      disposition: 'proposal'
    })
  })
  it('requires confirmation for each fact in a multi-entry patch', () => {
    expect(
      classify('确定用 PostgreSQL。决定使用 Redis。未确定的功能另行讨论。', ['PostgreSQL', 'Redis'])
    ).toMatchObject({ disposition: 'explicit' })
  })
})
