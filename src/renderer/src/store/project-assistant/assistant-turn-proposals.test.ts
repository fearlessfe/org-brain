import { describe, expect, it, vi } from 'vitest'
import { ContextProposalSchema, TurnEventSchema } from '@orca-cloud/project-assistant-contract'
import { createProjectAssistantStore } from './project-assistant-store'
import {
  context,
  conversation,
  createAssistantFixture,
  ok,
  project,
  turn
} from './assistant.test-fixture'

describe('proposals produced by the current conversation', () => {
  it.each(['completed', 'failed'] as const)(
    'refreshes saved proposals after a %s answer without a project notification',
    async (kind) => {
      const fixture = createAssistantFixture()
      const store = createProjectAssistantStore(fixture.bridge)
      try {
        await store.start()
        await store.selectProject(project.id)
        await store.selectConversation(conversation.id)
        await store.submit({
          conversationId: conversation.id,
          requestId: turn.requestId,
          text: 'Consider exporting Markdown',
          mode: { kind: 'chat' }
        })
        const proposal = ContextProposalSchema.parse({
          id: 'a0000000-0000-4000-8000-000000000001',
          projectId: project.id,
          turnId: turn.id,
          messageId: turn.messageId,
          baseVersion: 0,
          patch: [
            {
              kind: 'add',
              category: 'open-question',
              text: 'Consider exporting Markdown',
              source: { kind: 'message', messageId: turn.messageId }
            }
          ],
          status: 'pending'
        })
        vi.spyOn(fixture.bridge, 'listProposals').mockResolvedValue(
          ok({ items: [proposal], nextCursor: null })
        )
        fixture.emitTurn(
          ok(
            TurnEventSchema.parse({
              contractVersion: 1,
              turnId: turn.id,
              attemptId: turn.attempt.id,
              sequence: 1,
              event: {
                kind: 'state',
                state:
                  kind === 'completed'
                    ? { kind, messageId: turn.messageId }
                    : {
                        kind,
                        error: {
                          code: 'model-failed',
                          message: 'Provider failed after extraction',
                          retryable: true
                        }
                      }
              }
            })
          )
        )
        await vi.waitFor(() =>
          expect(store.getState().proposals).toEqual({
            kind: 'ready',
            value: { items: [proposal], nextCursor: null }
          })
        )
        expect(store.getState().context).toEqual({ kind: 'ready', value: context })
      } finally {
        store.dispose()
      }
    }
  )
})
