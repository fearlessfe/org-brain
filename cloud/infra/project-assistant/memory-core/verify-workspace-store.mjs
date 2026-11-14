import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { SqliteMetadataStore } from '/app/src/metadata/store/sqlite-adapter.ts'
import { MetadataService } from '/app/src/metadata/service/metadata-service.ts'
import { reconcileOrcaWorkspace, getOrcaWorkspaceUserKey } from '/app/src/gateway/orca-workspace.ts'

const owner = '01000000-0000-4000-8000-000000000001'
const member = '01000000-0000-4000-8000-000000000002'
const projectId = '02000000-0000-4000-8000-000000000001'
const otherId = '02000000-0000-4000-8000-000000000002'
const directory = await mkdtemp(path.join(tmpdir(), 'orca-workspace-proof-'))
const database = path.join(directory, 'metadata.db')
let store = new SqliteMetadataStore(database)
await store.init()
let service = new MetadataService(store, 'orca-workspace-proof')
const account = (subject, role) => ({
  subject,
  role,
  status: 'active',
  displayName: subject === owner ? 'Owner' : 'Member',
  accountStatus: 'active',
  accountCheckedAt: '2026-01-01T00:00:00.000Z'
})
const initial = {
  protocol: 'orca-workspace-v1',
  projectId,
  revision: 1,
  name: 'Same name',
  description: 'Existing memory scopes stay stable',
  status: 'active',
  ownerSubject: owner,
  members: [account(owner, 'owner'), account(member, 'member')]
}
try {
  const first = await reconcileOrcaWorkspace(service, initial)
  await Promise.all(Array.from({ length: 5 }, () => reconcileOrcaWorkspace(service, initial)))
  assert.equal(first.team_id, `orca-project-assistant-${projectId}`)
  assert.equal(first.agent_id, `project-assistant:${projectId}`)
  assert.equal((await store.listUsers(null)).total, 2)
  assert.equal((await store.listAgentsByTeam(first.team_id, null)).total, 1)
  assert.equal((await store.getTeamMember(first.team_id, owner)).role, 'admin')
  assert.equal((await store.getTeamMember(first.team_id, member)).role, 'member')
  await store.addTeamMember({ team_id: first.team_id, user_id: member, role: 'admin' })
  await reconcileOrcaWorkspace(service, initial)
  assert.equal((await store.getTeamMember(first.team_id, member)).role, 'member')
  const assetId = `chat_memory-${first.team_id}-${first.agent_id}`
  assert.equal((await store.getAssetById(assetId)).visibility, 'private')
  assert.equal((await store.getAgentById(first.agent_id)).visibility, 'team')
  const originalKey = await getOrcaWorkspaceUserKey(service, { subject: owner })
  assert.equal(originalKey.user_id, owner)
  assert.ok(originalKey.user_key.length > 10)
  await reconcileOrcaWorkspace(service, { ...initial, projectId: otherId })
  assert.equal((await store.listUsers(null)).total, 2)
  assert.equal((await store.listTeamsByUser(owner, null)).total, 2)
  const changed = {
    ...initial,
    revision: 2,
    name: 'Renamed',
    members: [account(owner, 'owner'), { ...account(member, 'member'), status: 'revoked' }]
  }
  await reconcileOrcaWorkspace(service, changed)
  assert.equal(await store.getTeamMember(first.team_id, member), null)
  assert.equal((await store.getUserById(member)).status, 'active')
  assert.equal(
    (await store.getTeamMember(`orca-project-assistant-${otherId}`, member)).status,
    'active'
  )
  assert.equal((await store.getTeamById(first.team_id)).name, 'Renamed')
  await assert.rejects(reconcileOrcaWorkspace(service, initial))
  await assert.rejects(
    reconcileOrcaWorkspace(service, { ...changed, name: 'Conflicting revision' })
  )
  await store.close()
  store = new SqliteMetadataStore(database)
  await store.init()
  service = new MetadataService(store, 'orca-workspace-proof')
  await assert.rejects(reconcileOrcaWorkspace(service, initial))
  await reconcileOrcaWorkspace(service, changed)
  assert.deepEqual(await getOrcaWorkspaceUserKey(service, { subject: owner }), originalKey)
  const later = {
    ...changed,
    revision: 3,
    members: [
      account(owner, 'owner'),
      {
        ...account(member, 'member'),
        accountStatus: 'inactive',
        accountCheckedAt: '2026-01-02T00:00:00.000Z'
      }
    ]
  }
  await reconcileOrcaWorkspace(service, later)
  assert.equal((await store.getUserById(member)).status, 'inactive')
  await assert.rejects(getOrcaWorkspaceUserKey(service, { subject: member }))
  await reconcileOrcaWorkspace(service, { ...initial, projectId: otherId, revision: 2 })
  assert.equal((await store.getUserById(member)).status, 'inactive')
  await reconcileOrcaWorkspace(service, { ...later, revision: 4, status: 'archived' })
  assert.equal((await store.getAgentById(first.agent_id)).status, 'inactive')
  assert.equal((await store.getAssetById(assetId)).visibility, 'private')
  const add = store.addTeamMember.bind(store)
  store.addTeamMember = () => {
    throw new Error('injected store failure')
  }
  const retry = { ...later, revision: 5 }
  await assert.rejects(reconcileOrcaWorkspace(service, retry))
  assert.equal(
    JSON.parse((await store.getTeamById(first.team_id)).metadata_json).orca_workspace_v1.state,
    'pending'
  )
  await assert.rejects(reconcileOrcaWorkspace(service, { ...later, revision: 4 }))
  store.addTeamMember = add
  await reconcileOrcaWorkspace(service, retry)
  assert.equal(
    JSON.parse((await store.getTeamById(first.team_id)).metadata_json).orca_workspace_v1.state,
    'applied'
  )
  await store.addTeamMember({ team_id: first.team_id, user_id: 'unexpected-user', role: 'admin' })
  await reconcileOrcaWorkspace(service, retry)
  assert.equal(await store.getTeamMember(first.team_id, 'unexpected-user'), null)
  const transferred = {
    ...retry,
    revision: 6,
    ownerSubject: member,
    members: [
      account(owner, 'member'),
      { ...account(member, 'owner'), accountCheckedAt: '2026-01-03T00:00:00.000Z' }
    ]
  }
  await reconcileOrcaWorkspace(service, transferred)
  assert.equal((await store.getTeamById(first.team_id)).owner_user_id, member)
  assert.equal((await store.getAgentById(first.agent_id)).owner_user_id, member)
  assert.equal((await store.getTeamMember(first.team_id, member)).role, 'admin')
  assert.equal((await store.getTeamMember(first.team_id, owner)).role, 'member')
  assert.equal((await store.getAssetById(assetId)).owner_user_id, owner)
  assert.equal((await store.getAssetById(assetId)).visibility, 'private')
  await reconcileOrcaWorkspace(service, {
    ...transferred,
    revision: 7,
    members: transferred.members.map((entry) =>
      entry.subject === owner ? { ...entry, status: 'revoked' } : entry
    )
  })
  assert.equal(await store.getTeamMember(first.team_id, owner), null)
  assert.equal((await store.getTeamMember(first.team_id, member)).role, 'admin')
  assert.equal((await store.getAssetById(assetId)).owner_user_id, owner)
  await assert.rejects(reconcileOrcaWorkspace(service, { ...initial, members: [] }))
  await assert.rejects(reconcileOrcaWorkspace(service, { ...initial, ownerSubject: member }))
  console.log(
    JSON.stringify({
      kind: 'passed',
      checks: [
        'stable-existing-team-agent-user-ids',
        'concurrent-idempotent-retries',
        'normal-user-key',
        'same-name-distinct-workspaces',
        'shared-user-multiple-memberships',
        'owner-member-role-mapping',
        'rename-keeps-bindings',
        'revoke-preserves-other-team',
        'stale-and-conflicting-revisions-rejected',
        'restart-persisted-watermark-and-user-key',
        'account-status-observation-order',
        'archived-agent',
        'private-asset-preserved',
        'invalid-owner-rejected',
        'partial-write-watermark-and-retry',
        'unexpected-grants-removed',
        'owner-transfer-updates-team-agent-and-roles',
        'former-owner-revoked-with-private-assets-preserved'
      ]
    })
  )
} finally {
  await store.close()
  await rm(directory, { recursive: true, force: true })
}
