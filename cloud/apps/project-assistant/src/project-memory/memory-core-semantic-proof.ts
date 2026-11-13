import type { z } from 'zod'
import type { MemoryCoreIndexProofSchema } from './memory-core-contract.js'
import { MemoryCoreFailure } from './memory-core-http.js'

export function requireIndexedRecords(
  proof: z.infer<typeof MemoryCoreIndexProofSchema> | undefined,
  recordIds: string[]
) {
  if (proof === undefined) throw new MemoryCoreFailure('unsupported')
  const indexed = new Set(proof.indexed_ids)
  if (
    indexed.size !== proof.indexed_ids.length ||
    proof.indexed_ids.some((id) => !recordIds.includes(id))
  )
    throw new MemoryCoreFailure('invalid-source')
  if (recordIds.some((id) => !indexed.has(id))) throw new MemoryCoreFailure('unavailable')
}
