import { expect, it } from 'vitest'
import { officialConfig } from './official-fixture.test-support.js'
import { createCodeGraphPanel, memoryPanelUrl, Repository } from './code-graph-panel.js'

it('uses the stock panel port or an explicit panel origin for custom deployments', () => {
  expect(memoryPanelUrl(officialConfig)).toBe('http://hub:8125')
  expect(
    memoryPanelUrl({ ...officialConfig, knowledgeUrl: 'https://knowledge.example.org' })
  ).toBeUndefined()
  expect(memoryPanelUrl({ ...officialConfig, panelUrl: 'https://hub.example.org' })).toBe(
    'https://hub.example.org'
  )
})

it('accepts HTTPS and Git SSH repositories without inline credentials or Git options', () => {
  for (const repositoryUrl of [
    'https://example.org/team/repo.git',
    'ssh://git@example.org:2222/team/repo.git'
  ])
    expect(Repository.safeParse({ repositoryUrl, branch: 'release/2026.11' }).success).toBe(true)
  for (const repositoryUrl of [
    'invalid',
    'file:///tmp/repo',
    'https://user:secret@example.org/team/repo',
    'https://example.org/team/r?token=x'
  ])
    expect(Repository.safeParse({ repositoryUrl, branch: 'main' }).success).toBe(false)
  expect(
    Repository.safeParse({ repositoryUrl: 'https://example.org/team/repo.git', branch: '--help' })
      .success
  ).toBe(false)
})

it('only returns the public key from the current user and team in Hub', async () => {
  const key = 'ssh-rsa AAAAB3NzaC1yc2E= tdai-codegraph:fixture'
  const panel = createCodeGraphPanel({
    url: 'http://panel',
    config: officialConfig,
    userKey: 'fixture',
    teamId: 'team',
    agentId: 'agent',
    signal: new AbortController().signal,
    transport: async (url, init) => {
      expect(String(url)).toBe('http://panel/api/v1/knowledge/code-graph/ssh-key/ensure')
      expect(JSON.parse(String(init?.body))).toEqual({ team_id: 'team' })
      expect(new Headers(init?.headers).get('x-tdai-user-key')).toBe('fixture')
      return Response.json({ code: 0, data: { public_key: key, username: 'internal' } })
    }
  })
  expect(await panel.publicKey()).toEqual({ public_key: key })
})
