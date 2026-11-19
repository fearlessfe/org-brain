import { expect, it } from 'vitest'
import { z } from 'zod'
import { CloudSecretUseDetailsSchema } from '@orca-cloud/project-assistant-contract'
import { cloudSecretToolCatalog } from '../cloud-secrets/model-tools.js'
import { createMastraModelPort } from './mastra-model.js'
import {
  captureTransport,
  configuration,
  conversation,
  modelEvents,
  modelToolEvents,
  snapshot,
  streamResponse
} from './model-fixture.test-support.js'

const command = {
  credentialName: 'fixture-credential',
  reason: 'Check authentication',
  program: '/bin/sh',
  argv: ['-c', 'exit 0'],
  delivery: { kind: 'stdin' }
}

it.each([configuration.model, 'glm-5.3'])(
  'publishes the executable path requirement to %s',
  (model) => {
    const tool = cloudSecretToolCatalog(model).find((tool) => tool.name === 'orca_use_secret')
    const { properties } = z
      .object({
        properties: z.object({
          program: z.object({
            type: z.literal('string'),
            pattern: z.string(),
            description: z.string()
          })
        })
      })
      .parse(tool?.input_schema)
    const pattern = new RegExp(properties.program.pattern, 'u')
    expect(pattern.test('/bin/sh')).toBe(true)
    expect(pattern.test('sh')).toBe(false)
    expect(properties.program.description).toContain('/bin/sh')
  }
)

it.each(['sh', 'bin/sh', '/bin/sh\n', '/bin/hidden\u202e'])(
  'rejects an invalid executable without weakening command validation: %j',
  (program) => {
    expect(CloudSecretUseDetailsSchema.safeParse({ ...command, program }).success).toBe(false)
  }
)

it.each([
  configuration,
  {
    ...configuration,
    model: 'glm-5.3',
    baseUrl: 'https://open.bigmodel.cn/api/anthropic/v1'
  }
])(
  'continues $model after an absolute executable reaches the approval session',
  async (configuration) => {
    let calls = 0
    const received: unknown[] = []
    const capture = captureTransport(() =>
      ++calls === 1
        ? streamResponse(modelToolEvents('orca_use_secret', command))
        : streamResponse(modelEvents('Execution completed.'))
    )
    const port = createMastraModelPort({
      conversation,
      configuration,
      transport: capture.transport,
      secretSession: () => ({
        projects: async () => {
          throw new Error('Unexpected GitLab search')
        },
        find: async () => ({ credentials: [], more: false }),
        request: async () => {
          throw new Error('Unexpected credential collection')
        },
        use: async (input) => {
          received.push(input)
          return { status: 'succeeded', credentialName: command.credentialName }
        }
      })
    })
    const events = []
    const sample = snapshot()
    for await (const event of port.stream({
      snapshot: { ...sample, input: { ...sample.input, model: configuration.model } },
      signal: new AbortController().signal
    }))
      events.push(event)
    expect(received).toEqual([command])
    expect(events.at(-1)).toMatchObject({ kind: 'finished', reason: 'complete' })
    expect(capture.requests).toHaveLength(2)
  }
)
