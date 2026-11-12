import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  OperationSchemas,
  SubmitTurnSchema,
  type ProjectAssistantBridge
} from '@orca-cloud/project-assistant-contract'

describe('desktop project assistant contract package', () => {
  it('consumes the packaged schema alongside desktop Zod without composing schema versions', () => {
    const raw = z.unknown().parse({
      conversationId: '11111111-1111-4111-8111-111111111111',
      requestId: '22222222-2222-4222-8222-222222222222',
      text: 'hello',
      mode: { kind: 'chat' }
    })
    const input: Parameters<ProjectAssistantBridge['submitTurn']>[0] = SubmitTurnSchema.parse(raw)
    expect(input.mode.kind).toBe('chat')
    expect(
      OperationSchemas.createProject.input.safeParse({
        name: 'test',
        requestId: input.requestId,
        owner: 'spoof'
      }).success
    ).toBe(false)
  })
})
