import { randomUUID } from 'node:crypto'
import {
  ContextVersionSchema,
  EntryIdSchema,
  type ContextPatch,
  type ContextVersion
} from '@orca-cloud/project-assistant-contract'
import { fail } from '../project-domain/domain-error.js'
import { visibleContextSources, type ContextAudience } from './context-visibility.js'

export function patchContextEntries(context: ContextVersion, patch: ContextPatch) {
  const entries = new Map(context.entries.map((entry) => [entry.id, entry]))
  for (const change of patch) {
    if (change.kind === 'add') {
      const id = EntryIdSchema.parse(randomUUID())
      entries.set(id, { id, category: change.category, text: change.text, source: change.source })
    } else {
      const entry = entries.get(change.entryId)
      if (!entry) fail('invalid-input')
      if (change.kind === 'remove') entries.delete(change.entryId)
      else entries.set(entry.id, { ...entry, text: change.text, source: change.source })
    }
  }
  const result = [...entries.values()]
  if (result.length > 500) fail('input-too-large')
  return ContextVersionSchema.shape.entries.parse(result)
}

export async function assertContextSources(
  input: ContextAudience & { sources: ContextPatch[number]['source'][] }
) {
  const visible = await visibleContextSources(input, input.sources)
  if (input.sources.some((source) => !visible(source))) fail('not-found')
}
