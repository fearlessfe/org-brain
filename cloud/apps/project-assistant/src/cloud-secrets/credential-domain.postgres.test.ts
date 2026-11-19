import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  generationFixture,
  identity,
  stranger,
  ok
} from '../../test-support/generation-database.js'
import { createCloudSecrets } from './credential-domain.js'
import type { CloudSecretExecutor } from './secret-executor.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'cloud personal credentials',
  { timeout: 30_000 },
  () => {
    let fixture: Awaited<ReturnType<typeof generationFixture>>
    const controllers: AbortController[] = []
    beforeEach(async () => {
      fixture = await generationFixture()
    })
    afterEach(async () => {
      controllers.forEach((controller) => controller.abort())
      controllers.length = 0
      await fixture?.close()
    })
    function secrets(executor?: CloudSecretExecutor) {
      return createCloudSecrets({
        pool: fixture.database.applicationPool,
        key: 'ab'.repeat(32),
        serverName: 'Cloud test',
        issuer: identity.issuer,
        ...(executor ? { executor } : {})
      })
    }
    async function active(owner = identity) {
      const thread = await fixture.conversation(owner)
      const turn = ok(
        await fixture.domain.submitTurn({
          identity: owner,
          input: {
            conversationId: thread.conversation.id,
            requestId: randomUUID(),
            text: 'Credential test',
            mode: { kind: 'chat' },
            secretInteractions: 1
          }
        })
      )
      const queued = { ...thread, turn }
      const claim = ok(
        await fixture.domain.claim({
          identity: owner,
          turnId: queued.turn.id,
          workerId: 'secret-test',
          leaseMs: 300_000
        })
      )
      const controller = new AbortController()
      controllers.push(controller)
      return {
        ...queued,
        claim,
        controller,
        address: { turnId: queued.turn.id, expectedAttemptId: queued.turn.attempt.id }
      }
    }
    async function pending(
      domain: ReturnType<typeof secrets>,
      address: Awaited<ReturnType<typeof active>>['address'],
      owner = identity
    ) {
      return vi.waitFor(
        async () => {
          const value = ok(
            await domain.getSecretRequest({ identity: owner, input: address })
          ).request
          if (!value) throw new Error('Missing credential interaction')
          return value
        },
        { timeout: 10_000 }
      )
    }
    it('encrypts uploads, keeps canaries out of messages and denies another team member', async () => {
      const domain = secrets(),
        turn = await active()
      await fixture.database.pool.query(
        "INSERT INTO project_assistant.project_members(project_id,subject,role,status) VALUES($1,$2,'member','active')",
        [turn.project.id, stranger.subject]
      )
      await fixture.database.pool.query(
        "INSERT INTO project_assistant.conversation_participants(id,conversation_id,project_id,kind,subject) VALUES($1,$2,$3,'user',$4)",
        [randomUUID(), turn.conversation.id, turn.project.id, stranger.subject]
      )
      const waiting = domain
        .forClaim(turn.claim)
        .request({ credentialName: 'smtp-password', reason: 'Mail login' }, turn.controller.signal)
      const request = await pending(domain, turn.address)
      expect(
        await domain.getSecretRequest({ identity: stranger, input: turn.address })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      const body = { ...turn.address, id: request.id, value: 'synthetic-private-password-canary' }
      expect(await domain.submitSecret({ identity: stranger, input: body })).toMatchObject({
        kind: 'error',
        error: { code: 'not-found' }
      })
      expect(ok(await domain.submitSecret({ identity, input: body }))).toEqual({
        status: 'submitted',
        credentialName: 'smtp-password'
      })
      expect(await waiting).toEqual({ status: 'submitted', credentialName: 'smtp-password' })
      const stored = await fixture.database.pool.query(
        'SELECT envelope FROM project_assistant.cloud_credentials'
      )
      expect(stored.rows).toHaveLength(1)
      const messages = await fixture.database.pool.query(
        'SELECT text FROM project_assistant.messages'
      )
      const requests = await fixture.database.pool.query(
        'SELECT request,receipt FROM project_assistant.user_requests'
      )
      expect(JSON.stringify([stored.rows, messages.rows, requests.rows])).not.toContain(body.value)
      await fixture.database.pool.query(
        "UPDATE project_assistant.user_requests SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
        [request.id]
      )
      expect(ok(await domain.submitSecret({ identity, input: body }))).toEqual({
        status: 'submitted',
        credentialName: 'smtp-password'
      })
    })
    it('finds service accounts across conversations without exposing values or another owner', async () => {
      const domain = secrets(),
        first = await active()
      for (const account of ['root', 'pengzhen']) {
        const waiting = domain.forClaim(first.claim).request(
          {
            service: 'https://git.cowithai.com/',
            account,
            kind: 'password',
            reason: 'Save GitLab login'
          },
          first.controller.signal
        )
        const request = await pending(domain, first.address)
        expect(request.reason).toContain(account)
        expect(request.reason).toContain('git.cowithai.com')
        expect(request).not.toHaveProperty('identity')
        ok(
          await domain.submitSecret({
            identity,
            input: {
              ...first.address,
              id: request.id,
              value: `private-${account}-canary`
            }
          })
        )
        expect(await waiting).toMatchObject({ status: 'submitted' })
      }
      const later = await active(),
        other = await active(stranger)
      const found = await domain
        .forClaim(later.claim)
        .find({ service: 'https://git.cowithai.com/group/repo.git' })
      expect(found.credentials.map((item) => item.account).sort()).toEqual(['pengzhen', 'root'])
      expect(found.more).toBe(false)
      expect(JSON.stringify(found)).not.toContain('canary')
      const selected = await domain
        .forClaim(later.claim)
        .find({ service: 'git.cowithai.com', account: 'pengzhen' })
      expect(selected.credentials).toHaveLength(1)
      expect(selected.credentials[0]?.account).toBe('pengzhen')
      expect(await domain.forClaim(other.claim).find({ service: 'git.cowithai.com' })).toEqual({
        credentials: [],
        more: false
      })
      ok(
        await fixture.domain.cancelTurn({
          identity,
          input: { ...later.address, requestId: randomUUID() }
        })
      )
      await expect(
        domain.forClaim(later.claim).find({ service: 'git.cowithai.com' })
      ).rejects.toThrow()
    })
    it('shares only the approved GitLab page for the current owner and service', async () => {
      const page = {
        status: 'listed' as const,
        projects: [
          { name: 'Orca', path: 'group/orca', url: 'https://git.cowithai.com/group/orca' }
        ],
        more: false
      }
      const projects = vi.fn<NonNullable<CloudSecretExecutor['projects']>>(async (input) => {
        expect(input.command.argv).toEqual([
          '/opt/orca/gitlab-projects.mjs',
          'git.cowithai.com',
          'orca',
          '1'
        ])
        expect(Buffer.from(input.value).toString()).toBe('synthetic-read-token')
        return page
      })
      const domain = secrets({
        projects,
        execute: async () => {
          throw new Error('Unexpected arbitrary command')
        }
      })
      const turn = await active()
      const session = domain.forClaim(turn.claim)
      for (const service of ['other.test', 'git.cowithai.com']) {
        const upload = session.request(
          { service, kind: 'token', reason: 'Find repositories' },
          turn.controller.signal
        )
        const form = await pending(domain, turn.address)
        ok(
          await domain.submitSecret({
            identity,
            input: { ...turn.address, id: form.id, value: 'synthetic-read-token' }
          })
        )
        const { credentialName } = await upload
        const input = { credentialName, search: 'orca', page: 1 }
        if (service === 'other.test') {
          expect(await session.projects(input, turn.controller.signal)).toEqual({
            status: 'token_required'
          })
          continue
        }
        for (const decision of ['cancel', 'approve'] as const) {
          const read = session.projects(input, turn.controller.signal)
          const confirm = await pending(domain, turn.address)
          expect(confirm.reason).toContain('share')
          expect(projects).not.toHaveBeenCalled()
          ok(
            await domain.resolveSecretRequest({
              identity,
              input: { ...turn.address, id: confirm.id, decision }
            })
          )
          expect(await read).toEqual(
            decision === 'cancel' ? { status: 'cancelled', credentialName } : page
          )
        }
      }
      expect(projects).toHaveBeenCalledTimes(1)
    })
    it('requires a single owner approval and gives the executor bytes without returning them', async () => {
      const executed: unknown[] = []
      const execute = vi.fn<CloudSecretExecutor['execute']>(async (input) => {
        executed.push({
          operationId: input.operationId,
          subject: input.subject,
          value: Buffer.from(input.value).toString(),
          cwd: input.command.cwd
        })
        return 'succeeded'
      })
      const domain = secrets({ execute }),
        turn = await active()
      const upload = domain
        .forClaim(turn.claim)
        .request({ credentialName: 'mail', reason: 'Mail' }, turn.controller.signal)
      const first = await pending(domain, turn.address)
      ok(
        await domain.submitSecret({
          identity,
          input: { ...turn.address, id: first.id, value: 'execution-secret-canary' }
        })
      )
      await upload
      const use = domain.forClaim(turn.claim).use(
        {
          credentialName: 'mail',
          reason: 'Login',
          program: '/usr/bin/example',
          argv: [],
          delivery: { kind: 'stdin' }
        },
        turn.controller.signal
      )
      const request = await pending(domain, turn.address)
      expect(execute).not.toHaveBeenCalled()
      const input = { ...turn.address, id: request.id, decision: 'approve' as const }
      await Promise.all([
        domain.resolveSecretRequest({ identity, input }),
        domain.resolveSecretRequest({ identity, input })
      ])
      expect(await use).toEqual({ status: 'succeeded', credentialName: 'mail' })
      expect(execute).toHaveBeenCalledTimes(1)
      await fixture.database.pool.query(
        "UPDATE project_assistant.user_requests SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
        [request.id]
      )
      expect(ok(await domain.resolveSecretRequest({ identity, input }))).toEqual({
        status: 'succeeded',
        credentialName: 'mail'
      })
      expect(executed).toEqual([
        {
          operationId: request.id,
          subject: identity.subject,
          value: 'execution-secret-canary',
          cwd: '/work'
        }
      ])
      expect(
        JSON.stringify(
          (
            await fixture.database.pool.query(
              'SELECT request,receipt FROM project_assistant.user_requests'
            )
          ).rows
        )
      ).not.toContain('execution-secret-canary')
      const later = domain.forClaim(turn.claim).use(
        {
          credentialName: 'mail',
          reason: 'Another command',
          program: '/usr/bin/example',
          argv: [],
          delivery: { kind: 'stdin' }
        },
        turn.controller.signal
      )
      const stale = await pending(domain, turn.address)
      ok(
        await fixture.domain.cancelTurn({
          identity,
          input: { ...turn.address, requestId: randomUUID() }
        })
      )
      expect(
        await domain.resolveSecretRequest({
          identity,
          input: { ...turn.address, id: stale.id, decision: 'approve' }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'attempt-conflict' } })
      expect(await later).toEqual({ status: 'unavailable', credentialName: 'mail' })
      expect(execute).toHaveBeenCalledTimes(1)
    })
    it('replaces the saved value when the same credential identity is submitted again', async () => {
      const executed: string[] = []
      const domain = secrets({
        execute: async (input) => {
          executed.push(Buffer.from(input.value).toString())
          return 'succeeded'
        }
      })
      const turn = await active()
      async function upload(value: string) {
        const waiting = domain.forClaim(turn.claim).request(
          {
            service: 'https://git.cowithai.com/',
            account: 'root',
            kind: 'password',
            reason: 'Replace expired GitLab login'
          },
          turn.controller.signal
        )
        const request = await pending(domain, turn.address)
        ok(
          await domain.submitSecret({
            identity,
            input: { ...turn.address, id: request.id, value }
          })
        )
        const receipt = await waiting
        expect(receipt.status).toBe('submitted')
        return receipt.credentialName
      }
      const original = await upload('original-private-canary')
      const replacement = await upload('replacement-private-canary')
      expect(replacement).not.toBe(original)
      expect(
        await domain.forClaim(turn.claim).find({ service: 'git.cowithai.com', account: 'root' })
      ).toEqual({
        credentials: [
          {
            service: 'git.cowithai.com',
            account: 'root',
            kind: 'password',
            credentialName: replacement
          }
        ],
        more: false
      })
      expect(
        (await fixture.database.pool.query('SELECT name FROM project_assistant.cloud_credentials'))
          .rows
      ).toEqual([{ name: replacement }])
      const using = domain.forClaim(turn.claim).use(
        {
          credentialName: replacement,
          reason: 'Verify replacement',
          program: '/usr/bin/example',
          argv: [],
          delivery: { kind: 'stdin' }
        },
        turn.controller.signal
      )
      const request = await pending(domain, turn.address)
      ok(
        await domain.resolveSecretRequest({
          identity,
          input: { ...turn.address, id: request.id, decision: 'approve' }
        })
      )
      expect(await using).toEqual({ status: 'succeeded', credentialName: replacement })
      expect(executed).toEqual(['replacement-private-canary'])
      expect(
        await domain.forClaim(turn.claim).use(
          {
            credentialName: original,
            reason: 'Old reference must not survive replacement',
            program: '/usr/bin/example',
            argv: [],
            delivery: { kind: 'stdin' }
          },
          turn.controller.signal
        )
      ).toEqual({ status: 'missing', credentialName: original })
    })
    it('rejects expired leases and cancelled attempts before a form can store a credential', async () => {
      const domain = secrets(),
        turn = await active()
      const waiting = domain
        .forClaim(turn.claim)
        .request({ credentialName: 'stale', reason: 'Test' }, turn.controller.signal)
      const request = await pending(domain, turn.address)
      await fixture.database.pool.query(
        "UPDATE project_assistant.generation_attempts SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
        [turn.claim.attemptId]
      )
      expect(
        await domain.submitSecret({
          identity,
          input: { ...turn.address, id: request.id, value: 'must-not-persist' }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'attempt-conflict' } })
      expect(await waiting).toEqual({ status: 'unavailable', credentialName: 'stale' })
      expect(
        (await fixture.database.pool.query('SELECT 1 FROM project_assistant.cloud_credentials'))
          .rows
      ).toHaveLength(0)
    })
    it('expires requests without storing values and isolates identical names by owner', async () => {
      const domain = secrets(),
        first = await active(),
        second = await active(stranger)
      const expired = domain
        .forClaim(first.claim)
        .request({ credentialName: 'expired', reason: 'Expire test' }, first.controller.signal)
      const stale = await pending(domain, first.address)
      await fixture.database.pool.query(
        "UPDATE project_assistant.user_requests SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
        [stale.id]
      )
      expect(
        ok(
          await domain.submitSecret({
            identity,
            input: { ...first.address, id: stale.id, value: 'not-persisted' }
          })
        )
      ).toEqual({ status: 'expired', credentialName: 'expired' })
      expect(await expired).toEqual({ status: 'expired', credentialName: 'expired' })
      for (const item of [
        { active: first, owner: identity, value: 'owner-canary' },
        { active: second, owner: stranger, value: 'other-canary' }
      ]) {
        const wait = domain
          .forClaim(item.active.claim)
          .request(
            { credentialName: 'shared-name', reason: 'Account-specific' },
            item.active.controller.signal
          )
        const request = await pending(domain, item.active.address, item.owner)
        ok(
          await domain.submitSecret({
            identity: item.owner,
            input: { ...item.active.address, id: request.id, value: item.value }
          })
        )
        expect(await wait).toEqual({ status: 'submitted', credentialName: 'shared-name' })
      }
      expect(
        (
          await fixture.database.pool.query(
            'SELECT subject,name FROM project_assistant.cloud_credentials ORDER BY subject'
          )
        ).rows
      ).toHaveLength(2)
    })
  }
)
