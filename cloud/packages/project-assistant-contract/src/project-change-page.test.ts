import { describe, expect, it } from 'vitest'
import { ProjectChangePageSchema } from './desktop.js'

const change = {
  projectId: '11111111-1111-4111-8111-111111111111',
  sequence: 1,
  kind: 'context'
}

describe('project change replay boundary', () => {
  it('accepts bounded metadata pages and an empty terminal page', () => {
    expect(ProjectChangePageSchema.parse({ items: [change], hasMore: true }).items).toEqual([
      change
    ])
    expect(ProjectChangePageSchema.parse({ items: [], hasMore: false }).hasMore).toBe(false)
  })

  it('rejects sensitive payloads, unbounded pages and continuations that cannot advance', () => {
    for (const page of [
      { items: [{ ...change, text: 'private message' }], hasMore: false },
      { items: [], hasMore: true },
      { items: Array.from({ length: 101 }, () => change), hasMore: true },
      { items: [{ ...change, sequence: 0 }], hasMore: false },
      { items: [], hasMore: false, token: 'private token' }
    ]) {
      expect(ProjectChangePageSchema.safeParse(page).success).toBe(false)
    }
  })
})
