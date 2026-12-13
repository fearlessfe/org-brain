import { describe, expect, it } from 'vitest'
import {
  ApiErrorSchema,
  CapabilitiesSchema,
  ContextPatchSchema,
  deriveRepositoryName,
  GenerationStateSchema,
  IdentitySchema,
  MemberSchema,
  MemoryRecallSchema,
  OperationSchemas,
  ProjectIdSchema,
  ProjectInvitationSchema,
  ProjectMemberRoleSchema,
  ProjectSchema,
  RoomCliAgents,
  RoomCliIntentSchema,
  parseRoomCliRequest,
  SubmitTurnSchema,
  suggestRoomCliRequest,
  SseEventIdSchema,
  formatSseEventId,
  TurnEventSchema,
  WatchTurnSchema,
  WorkspaceRepositoryItemInputSchema,
  WorkspaceRepositoryItemInputsSchema
} from './index.js'

const id = '11111111-1111-4111-8111-111111111111'
const otherId = '22222222-2222-4222-8222-222222222222'
const submission = {
  conversationId: id,
  requestId: otherId,
  text: '记住首版范围',
  mode: { kind: 'chat' }
}

describe('project assistant wire boundary', () => {
  it('accepts JSON round trips and rejects caller-supplied authors or execution details', () => {
    expect(SubmitTurnSchema.parse(JSON.parse(JSON.stringify(submission))).text).toBe(
      submission.text
    )
    const original = '  保留原文\n'
    expect(SubmitTurnSchema.parse({ ...submission, text: original }).text).toBe(original)
    for (const extra of [
      { subject: id },
      { author: { kind: 'user', subject: id } },
      { url: 'https://example.com' },
      { cwd: '/tmp' },
      { sshHost: 'host' }
    ]) {
      expect(SubmitTurnSchema.safeParse({ ...submission, ...extra }).success).toBe(false)
    }
  })
  it('rejects malformed IDs, unknown modes, missing idempotency keys and oversized inputs', () => {
    expect(ProjectIdSchema.safeParse('project').success).toBe(false)
    for (const change of [
      { requestId: undefined },
      { mode: { kind: 'execute' } },
      { text: ' ' },
      { text: 'a'.repeat(48_001) }
    ]) {
      expect(SubmitTurnSchema.safeParse({ ...submission, ...change }).success).toBe(false)
    }
    expect(
      IdentitySchema.safeParse({
        kind: 'orca-cloud-user',
        issuer: 'https://auth.example.com',
        subject: id
      }).success
    ).toBe(false)
  })
  it('parses an @directive for every agent a local dispatch can run, and no other', () => {
    for (const agent of RoomCliAgents) {
      expect(parseRoomCliRequest(`@${agent} 分析登录超时`)).toEqual({
        host: undefined,
        stages: [{ agent, instruction: '分析登录超时' }]
      })
    }
    expect(
      RoomCliIntentSchema.parse({
        ...parseRoomCliRequest('@host Orca Desktop (mini)\n@codex 分析原因\n补充说明\n@claude 按方案修改'),
        version: 2
      })
    ).toEqual({
      version: 2,
      host: 'Orca Desktop (mini)',
      stages: [
        { agent: 'codex', instruction: '分析原因\n补充说明' },
        { agent: 'claude', instruction: '按方案修改' }
      ]
    })
    expect(suggestRoomCliRequest('请使用 claude 分析原因')).toEqual({
      host: undefined,
      stages: [{ agent: 'claude', instruction: '分析原因' }]
    })
    expect(parseRoomCliRequest('@gemini 分析原因')).toBeNull()
  })
  it('requires expected attempt and context versions for destructive or concurrent actions', () => {
    for (const operation of ['cancelTurn', 'retryTurn'] as const) {
      expect(
        OperationSchemas[operation].input.safeParse({ turnId: id, requestId: otherId }).success
      ).toBe(false)
      expect(
        OperationSchemas[operation].input.safeParse({
          turnId: id,
          requestId: otherId,
          expectedAttemptId: id
        }).success
      ).toBe(true)
    }
    expect(
      OperationSchemas.patchContext.input.safeParse({
        projectId: id,
        requestId: otherId,
        patch: [{ kind: 'remove', entryId: id, source: { kind: 'manual' } }]
      }).success
    ).toBe(false)
    expect(ContextPatchSchema.safeParse([]).success).toBe(false)
    expect(
      ContextPatchSchema.safeParse([{ kind: 'replace', text: 'new', source: { kind: 'manual' } }])
        .success
    ).toBe(false)
  })
  it('cannot represent successful recall when degraded or a completed attempt without a message', () => {
    expect(
      MemoryRecallSchema.parse({ kind: 'degraded', reason: 'unverified', records: [] }).kind
    ).toBe('degraded')
    expect(
      MemoryRecallSchema.safeParse({ kind: 'degraded', reason: 'unavailable', records: [{}] })
        .success
    ).toBe(false)
    expect(MemoryRecallSchema.safeParse({ kind: 'available', records: [] }).success).toBe(false)
    expect(GenerationStateSchema.safeParse({ kind: 'completed' }).success).toBe(false)
  })
  it('binds replay to a turn and rejects unknown event versions, unsafe or fractional sequences', () => {
    const cursor = { turnId: WatchTurnSchema.parse({ turnId: id }).turnId, sequence: 12 }
    expect(SseEventIdSchema.parse(formatSseEventId(cursor))).toEqual(cursor)
    for (const eventId of [
      `${id}:01`,
      `${id}:1.5`,
      `${id}:1e2`,
      `${id}:9007199254740992`,
      `${id}:-1`
    ]) {
      expect(SseEventIdSchema.safeParse(eventId).success).toBe(false)
    }
    expect(
      WatchTurnSchema.safeParse({ turnId: id, after: { turnId: otherId, sequence: 1 } }).success
    ).toBe(false)
    expect(
      WatchTurnSchema.parse({ turnId: id, after: { turnId: id, sequence: 0 } }).after?.sequence
    ).toBe(0)
    const event = {
      contractVersion: 1,
      turnId: id,
      attemptId: otherId,
      sequence: 1,
      event: { kind: 'state', state: { kind: 'queued' } }
    }
    expect(TurnEventSchema.safeParse(event).success).toBe(true)
    for (const sequence of [-1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(TurnEventSchema.safeParse({ ...event, sequence }).success).toBe(false)
    }
    expect(TurnEventSchema.safeParse({ ...event, contractVersion: 2 }).success).toBe(false)
  })
  it('does not promise unverified provider capability', () => {
    expect(
      CapabilitiesSchema.safeParse({
        contractVersion: 1,
        capabilitiesVersion: 1,
        model: { kind: 'supported' }
      }).success
    ).toBe(false)
    expect(
      ApiErrorSchema.parse({
        code: 'version-conflict',
        message: 'Context changed',
        retryable: false,
        currentVersion: 2
      }).currentVersion
    ).toBe(2)
  })
  it('derives repository names and rejects forged or duplicate repository catalog inputs', () => {
    expect(deriveRepositoryName('https://github.com/Acme/Mobile-App.git')).toBe('Mobile-App')
    expect(deriveRepositoryName('ssh://git@gitlab.com/org/backend.git')).toBe('backend')
    expect(deriveRepositoryName('git@gitlab.com:Group/Sub/Web.git')).toBe('Web')
    expect(deriveRepositoryName('https://éxample.com/Org/Repo.git/')).toBe('Repo')
    expect(deriveRepositoryName('https://éxample.com/')).toBe('xn--xample-9ua.com')
    expect(
      WorkspaceRepositoryItemInputSchema.safeParse({
        repositoryUrl: 'https://github.com/acme/web.git',
        canonicalCloneKey: 'github.com/acme/web',
        name: 'web'
      }).success
    ).toBe(false)
    for (const defaultBranch of ['--upload-pack=x', 'a..b', 'main branch'])
      expect(
        WorkspaceRepositoryItemInputSchema.safeParse({
          repositoryUrl: 'https://github.com/acme/web.git',
          defaultBranch
        }).success
      ).toBe(false)
    for (const repositoryUrl of [
      'ext::sh -c touch% /tmp/pwned',
      'file:///etc/passwd',
      'http://github.com/acme/web.git',
      'https://user:token@github.com/acme/web.git',
      'https://token@github.com/acme/web.git',
      'ssh://root@github.com/acme/web.git',
      'ssh://git@-oProxyCommand=evil/acme/web.git'
    ])
      expect(WorkspaceRepositoryItemInputSchema.safeParse({ repositoryUrl }).success).toBe(false)
    expect(
      WorkspaceRepositoryItemInputsSchema.safeParse([
        { repositoryUrl: 'https://github.com/Acme/Web.git', name: 'web-a' },
        { repositoryUrl: 'ssh://git@github.com/acme/web', name: 'web-b' }
      ]).success
    ).toBe(false)
    expect(
      WorkspaceRepositoryItemInputsSchema.safeParse([
        { repositoryId: id, repositoryUrl: 'https://github.com/acme/a.git', name: 'a' },
        { repositoryId: id, repositoryUrl: 'https://github.com/acme/b.git', name: 'b' }
      ]).success
    ).toBe(false)
  })
  it('validates Phase 2 member roles, project invitations, and revocation error codes', () => {
    for (const role of ['owner', 'maintainer', 'member'] as const) {
      expect(ProjectMemberRoleSchema.parse(role)).toBe(role)
      expect(
        MemberSchema.parse({ projectId: id, subject: otherId, role, status: 'active' }).role
      ).toBe(role)
    }
    expect(
      OperationSchemas.updateProjectMemberRole.input.safeParse({
        projectId: id,
        requestId: otherId,
        subject: otherId,
        role: 'owner'
      }).success
    ).toBe(false)
    expect(
      OperationSchemas.createProjectInvitation.input.parse({
        projectId: id,
        requestId: otherId,
        target: { kind: 'email', email: 'Teammate@Example.com' }
      })
    ).toMatchObject({
      role: 'member',
      target: { kind: 'email', email: 'Teammate@Example.com' }
    })
    expect(
      OperationSchemas.createProjectInvitation.input.parse({
        projectId: id,
        requestId: otherId,
        target: { kind: 'token', maxUses: 5 },
        role: 'maintainer',
        expiresInSeconds: 3600
      })
    ).toMatchObject({ role: 'maintainer', target: { kind: 'token', maxUses: 5 } })
    expect(
      OperationSchemas.createProjectInvitation.input.safeParse({
        projectId: id,
        requestId: otherId,
        target: { kind: 'token', maxUses: 0 }
      }).success
    ).toBe(false)
    expect(
      ProjectInvitationSchema.safeParse({
        id,
        projectId: id,
        kind: 'token',
        email: null,
        role: 'member',
        conversationIds: [],
        maxUses: 5,
        usedCount: 1,
        expiresAt: '2026-12-15T00:00:00Z',
        createdBy: otherId,
        createdAt: '2026-12-08T00:00:00Z',
        revokedAt: null
      }).success
    ).toBe(true)
    for (const code of [
      'forbidden',
      'host-revoked',
      'room-access-revoked',
      'run-revoked',
      'invitation-expired',
      'invitation-exhausted'
    ] as const) {
      expect(ApiErrorSchema.parse({ code, message: code, retryable: false }).code).toBe(code)
    }
    expect(
      ProjectSchema.parse({
        id,
        owner: otherId,
        name: 'Workspace',
        description: '',
        status: 'active',
        memberRole: 'maintainer',
        revision: 1,
        contextVersion: 0,
        updatedAt: '2026-12-08T00:00:00Z'
      }).memberRole
    ).toBe('maintainer')
  })
})
