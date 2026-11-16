import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import {
  OfficialMemoryCommandSchema,
  OfficialMemoryStatusSchema,
  OFFICIAL_MEMORY_CONTRACT
} from './official-memory.js'

const base = {
  protocol: OFFICIAL_MEMORY_CONTRACT,
  projectId: randomUUID(),
  requestId: randomUUID()
}
it.each(['opt-in', 'cutover', 'rollback'])(
  'validates idempotent %s commands without identity overrides',
  (action) => {
    expect(OfficialMemoryCommandSchema.safeParse({ ...base, action }).success).toBe(true)
    expect(
      OfficialMemoryCommandSchema.safeParse({ ...base, action, teamId: 'foreign' }).success
    ).toBe(false)
  }
)
it('requires immutable HTTPS repository sources and optimistic document versions', () => {
  const bind = {
    ...base,
    action: 'bind-repository',
    repositoryUrl: 'https://gitlab.example/team/repo',
    revision: 'a'.repeat(40)
  }
  expect(OfficialMemoryCommandSchema.safeParse(bind).success).toBe(true)
  for (const change of [
    { revision: 'main' },
    { revision: 'a'.repeat(12) },
    { repositoryUrl: 'https://token@gitlab.example/team/repo' },
    { repositoryUrl: 'http://gitlab.example/team/repo' }
  ])
    expect(OfficialMemoryCommandSchema.safeParse({ ...bind, ...change }).success).toBe(false)
  const document = {
    ...base,
    action: 'put-document',
    documentId: randomUUID(),
    expectedVersion: 0,
    title: 'Background',
    markdown: 'Canonical source'
  }
  expect(OfficialMemoryCommandSchema.safeParse(document).success).toBe(true)
  expect(OfficialMemoryCommandSchema.safeParse({ ...document, expectedVersion: -1 }).success).toBe(
    false
  )
  expect(
    OfficialMemoryCommandSchema.safeParse({
      ...base,
      action: 'revoke-document',
      documentId: document.documentId,
      expectedVersion: 1
    }).success
  ).toBe(true)
})
it('rejects fabricated capability states or secret fields in status responses', () => {
  const status = { protocol: OFFICIAL_MEMORY_CONTRACT, mode: 'backfill', generation: 1, scopes: [] }
  expect(OfficialMemoryStatusSchema.safeParse(status).success).toBe(true)
  expect(OfficialMemoryStatusSchema.safeParse({ ...status, userKey: 'secret' }).success).toBe(false)
})
