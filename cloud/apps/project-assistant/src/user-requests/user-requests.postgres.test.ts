import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  generationFixture,
  identity,
  stranger,
  ok
} from '../../test-support/generation-database.js'
import { createUserRequestStore } from './request-store.js'
import { createUserRequests } from './user-requests.js'
import { createCloudSecrets } from '../cloud-secrets/credential-domain.js'

const details = {
  questions: [
    {
      id: 'platform',
      prompt: 'Which platform?',
      options: [{ label: 'Web' }, { label: 'Desktop' }],
      multiple: false
    }
  ]
}
const response = {
  kind: 'answer',
  answers: [{ questionId: 'platform', selectedOptions: ['Web'], text: 'Mobile first.' }]
} as const

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'user questions share the credential request lifecycle',
  () => {
    let fixture: Awaited<ReturnType<typeof generationFixture>>
    let controller: AbortController
    beforeEach(async () => {
      fixture = await generationFixture()
      controller = new AbortController()
    })
    afterEach(async () => {
      controller.abort()
      await fixture?.close()
    })
    async function active() {
      const { turn } = await fixture.queued()
      const store = createUserRequestStore({
        pool: fixture.database.applicationPool,
        issuer: identity.issuer,
        serverName: 'Test server'
      })
      const domain = createUserRequests({
        store,
        serverName: 'Test server',
        credentials: true,
        credentialUse: false
      })
      const address = { turnId: turn.id, expectedAttemptId: turn.attempt.id }
      expect(ok(await domain.getUserRequest({ identity, input: address }))).toEqual({
        request: null
      })
      const claim = ok(
        await fixture.domain.claim({
          identity,
          turnId: turn.id,
          workerId: 'questions',
          leaseMs: 300_000
        })
      )
      const waiting = domain.forClaim(claim)(details, controller.signal)
      const request = await vi.waitFor(async () => {
        const request = ok(await domain.getUserRequest({ identity, input: address })).request
        if (!request) throw new Error('Question not ready')
        return request
      })
      return { turn, claim, store, domain, address, waiting, request }
    }
    it('authorizes the owner and returns the committed answer on a retried submission', async () => {
      const { domain, request, address, waiting } = await active()
      const input = {
        ...address,
        id: request.id,
        response: {
          ...response,
          answers: response.answers.map((answer) => ({
            ...answer,
            selectedOptions: [...answer.selectedOptions]
          }))
        }
      }
      expect(await domain.getUserRequest({ identity: stranger, input: address })).toMatchObject({
        kind: 'error',
        error: { code: 'not-found' }
      })
      expect(await domain.answerUserRequest({ identity: stranger, input })).toMatchObject({
        kind: 'error',
        error: { code: 'not-found' }
      })
      const answer = ok(await domain.answerUserRequest({ identity, input }))
      expect(answer).toEqual({ ...input.response, status: 'answered' })
      expect(ok(await domain.answerUserRequest({ identity, input }))).toEqual(answer)
      expect(await waiting).toEqual(answer)
    })
    it.each([
      [{ questionId: 'platform', selectedOptions: ['Unknown'], text: '' }],
      [{ questionId: 'platform', selectedOptions: ['Web', 'Desktop'], text: '' }],
      [{ questionId: 'platform', selectedOptions: [], text: ' ' }],
      [{ questionId: 'wrong', selectedOptions: ['Web'], text: '' }],
      [
        { questionId: 'platform', selectedOptions: ['Web'], text: '' },
        { questionId: 'platform', selectedOptions: ['Web'], text: '' }
      ]
    ])('rejects invalid answers without resolving the question (%j)', async (...answers) => {
      const { domain, request, address } = await active()
      expect(
        await domain.answerUserRequest({
          identity,
          input: { ...address, id: request.id, response: { kind: 'answer', answers } }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'invalid-input' } })
      expect(ok(await domain.getUserRequest({ identity, input: address })).request?.id).toBe(
        request.id
      )
    })
    it('cancels and expires without inventing an answer', async () => {
      const { domain, request, address, waiting, claim } = await active()
      ok(
        await domain.answerUserRequest({
          identity,
          input: { ...address, id: request.id, response: { kind: 'cancel' } }
        })
      )
      expect(await waiting).toEqual({ kind: 'answer', status: 'cancelled' })
      const again = domain.forClaim(claim)(details, controller.signal)
      const next = await vi.waitFor(async () => {
        const value = ok(await domain.getUserRequest({ identity, input: address })).request
        if (!value) throw new Error('Question not ready')
        return value
      })
      await fixture.database.pool.query(
        "UPDATE project_assistant.user_requests SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
        [next.id]
      )
      expect(await again).toEqual({ kind: 'answer', status: 'expired' })
    })
    it('shares one pending interaction with credentials and rejects a stopped attempt', async () => {
      const { domain, request, address, claim, store, turn } = await active()
      const secrets = createCloudSecrets({
        pool: fixture.database.applicationPool,
        key: 'ab'.repeat(32),
        issuer: identity.issuer,
        serverName: 'Test server',
        requests: store
      })
      expect(ok(await secrets.getSecretRequest({ identity, input: address })).request).toBeNull()
      expect(
        await secrets
          .forClaim(claim)
          .request({ credentialName: 'password', reason: 'Login' }, controller.signal)
      ).toEqual({ status: 'busy', credentialName: 'password' })
      ok(
        await fixture.domain.cancelTurn({
          identity,
          input: { ...address, requestId: randomUUID() }
        })
      )
      expect(
        await domain.answerUserRequest({
          identity,
          input: { ...address, id: request.id, response: { kind: 'cancel' } }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'attempt-conflict' } })
      expect(
        ok(await fixture.domain.getTurn({ identity, input: { turnId: turn.id } })).attempt.state
          .kind
      ).toBe('cancelled')
    })
  }
)
