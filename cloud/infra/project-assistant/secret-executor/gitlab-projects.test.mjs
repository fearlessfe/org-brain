import { test } from 'node:test'
import assert from 'node:assert/strict'
import { searchProjects } from './gitlab-projects.mjs'

const execution = {
  bytes: Buffer.from('test-token'),
  command: {
    program: '/usr/local/bin/node',
    delivery: { kind: 'stdin' },
    argv: ['/opt/orca/gitlab-projects.mjs', 'git.cowithai.com', 'team/orca & foo', '2']
  }
}
test('returns visible project identities with bounded pagination and a canonical link', async () => {
  const result = await searchProjects(execution, async (url, init) => {
    assert.equal(url.origin, 'https://git.cowithai.com')
    assert.equal(url.searchParams.get('search'), 'team/orca & foo')
    assert.equal(url.searchParams.get('page'), '2')
    assert.equal(init.redirect, 'manual')
    assert.equal(init.headers['PRIVATE-TOKEN'], 'test-token')
    return Response.json(
      [
        {
          name: 'Orca',
          path_with_namespace: 'team/orca',
          web_url: 'https://wrong.example',
          description: 'private detail'
        }
      ],
      { headers: { 'x-next-page': '3' } }
    )
  })
  assert.deepEqual(result, {
    status: 'listed',
    more: true,
    projects: [{ name: 'Orca', path: 'team/orca', url: 'https://git.cowithai.com/team/orca' }]
  })
})

test('distinguishes empty results and service, credential, and transport failures', async () => {
  assert.deepEqual(await searchProjects(execution, () => Response.json([])), {
    status: 'listed',
    projects: [],
    more: false
  })
  for (const [code, status] of [
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [429, 'rate_limited'],
    [302, 'service_error']
  ]) {
    assert.deepEqual(await searchProjects(execution, () => new Response(null, { status: code })), {
      status
    })
  }
  assert.deepEqual(
    await searchProjects(execution, () => {
      throw new Error('network')
    }),
    { status: 'connection_failed' }
  )
  assert.deepEqual(
    await searchProjects(execution, () =>
      Response.json([{ name: 'Bad', path_with_namespace: '../fake' }])
    ),
    { status: 'service_error' }
  )
})
