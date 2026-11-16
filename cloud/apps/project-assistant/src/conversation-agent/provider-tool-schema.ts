import {
  AnthropicSchemaCompatLayer,
  standardSchemaToJSONSchema,
  toStandardSchema,
  type PublicSchema
} from '@mastra/schema-compat'
import { z } from 'zod'

// Match Mastra's input conversion; execution retains the original strict schema.
export function providerToolSchema(schema: PublicSchema, model: string) {
  const layer = new AnthropicSchemaCompatLayer({
    modelId: model,
    provider: 'anthropic.messages',
    supportsStructuredOutputs: false
  })
  const compatible = layer.shouldApply()
    ? layer.processToCompatSchema(schema)
    : toStandardSchema(schema)
  return z.record(z.unknown()).parse(standardSchemaToJSONSchema(compatible, { io: 'input' }))
}
