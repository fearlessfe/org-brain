import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { API_PREFIX, OperationSchemas } from '@orca-cloud/project-assistant-contract'
import { createBackendHttpFixture } from '../../test-support/backend-http-fixture.js'

const details = {
  questions: [
    {
      id: 'scope',
      prompt: 'Choose a scope',
      options: [{ label: 'Web' }, { label: 'Desktop' }],
      multiple: false
    }
  ]
}
describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'ask_user through the production model, worker and HTTP routes',
  { timeout: 30_000 },
  () => {
    let fixture: Awaited<ReturnType<typeof createBackendHttpFixture>>
    beforeAll(async () => {
      fixture = await createBackendHttpFixture()
    })
    afterAll(async () => {
      await fixture?.close()
    })
    it('waits for a real submitted answer and continues the same SDK tool call without credential configuration', async () => {
      const capability = await fixture.call('getUserRequestCapability', {})
      expect(capability.status).toBe(200)
      expect(capability.body).toMatchObject({ questions: true, credentials: false })
      const project = OperationSchemas.createProject.output.parse(
        (await fixture.call('createProject', { requestId: randomUUID(), name: 'Question test' }))
          .body
      )
      const conversation = OperationSchemas.createConversation.output.parse(
        (
          await fixture.call('createConversation', {
            projectId: project.id,
            requestId: randomUUID(),
            title: 'Discussion'
          })
        ).body
      )
      fixture.setModelTool('ask_user', details)
      const turn = OperationSchemas.submitTurn.output.parse(
        (
          await fixture.call('submitTurn', {
            conversationId: conversation.id,
            requestId: randomUUID(),
            text: 'Ask me which scope to use.',
            mode: { kind: 'chat' },
            userInteractions: 1
          })
        ).body
      )
      const address = { turnId: turn.id, expectedAttemptId: turn.attempt.id }
      await expect
        .poll(
          async () =>
            OperationSchemas.getUserRequest.output.parse(
              (await fixture.call('getUserRequest', address)).body
            ).request?.kind,
          { timeout: 15_000 }
        )
        .toBe('question')
      const request = OperationSchemas.getUserRequest.output.parse(
        (await fixture.call('getUserRequest', address)).body
      ).request
      if (!request || request.kind !== 'question') throw new Error('Missing question')
      expect(
        OperationSchemas.getTurn.output.parse(
          (await fixture.call('getTurn', { turnId: turn.id })).body
        ).attempt.state.kind
      ).toBe('streaming')
      const answers = [
        { questionId: 'scope', selectedOptions: ['Web'], text: 'Start with the mobile layout.' }
      ]
      const result = await fixture.call('answerUserRequest', {
        ...address,
        id: request.id,
        response: { kind: 'answer', answers }
      })
      expect(result.status).toBe(200)
      expect(result.body).toEqual({ kind: 'answer', status: 'answered', answers })
      await expect
        .poll(
          async () =>
            OperationSchemas.getTurn.output.parse(
              (await fixture.call('getTurn', { turnId: turn.id })).body
            ).attempt.state.kind,
          { timeout: 15_000 }
        )
        .toBe('completed')
      expect(
        fixture.requests.some(
          (request) =>
            request.raw.includes('Start with the mobile layout.') &&
            request.raw.includes('tool_result')
        )
      ).toBe(true)
      const historyResponse = await fetch(`${fixture.base}${API_PREFIX}/operations/listMessages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${fixture.token}`,
          'Content-Type': 'application/json',
          'X-Orca-Response-Parts': '1',
          'X-Orca-User-Requests': '1'
        },
        body: JSON.stringify({ conversationId: conversation.id })
      })
      const history = OperationSchemas.listMessages.output.parse(await historyResponse.json())
      expect(history.items.at(-1)?.parts).toContainEqual(
        expect.objectContaining({
          kind: 'tool',
          name: 'ask_user',
          question: details,
          answer: { kind: 'answer', status: 'answered', answers }
        })
      )
      const legacyResponse = await fetch(`${fixture.base}${API_PREFIX}/operations/listMessages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${fixture.token}`,
          'Content-Type': 'application/json',
          'X-Orca-Response-Parts': '1'
        },
        body: JSON.stringify({ conversationId: conversation.id })
      })
      const legacy = OperationSchemas.listMessages.output.parse(await legacyResponse.json())
      const oldTool = legacy.items.at(-1)?.parts?.find((part) => part.kind === 'tool')
      expect(oldTool).toMatchObject({ kind: 'tool', name: 'ask_user', state: 'completed' })
      expect(oldTool).not.toHaveProperty('question')
      expect(oldTool).not.toHaveProperty('answer')
      expect(fixture.didWorkerFail()).toBe(false)
    })
  }
)
