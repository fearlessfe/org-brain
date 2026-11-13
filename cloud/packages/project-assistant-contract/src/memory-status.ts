import { z } from 'zod'
import { VersionSchema } from './identity.js'
import { MemoryRecallSchema } from './snapshot.js'

export const MemoryFailureSchema = MemoryRecallSchema.options[1].shape.reason
const CleanupSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('clear-at-last-check') }).strict(),
  z.object({ kind: z.literal('pending') }).strict(),
  z.object({ kind: z.literal('degraded'), reason: MemoryFailureSchema }).strict()
])
const StatusSchema = z.object({ contextVersion: VersionSchema, cleanup: CleanupSchema })
export const MemoryIndexStatusSchema = z.discriminatedUnion('kind', [
  StatusSchema.extend({ kind: z.literal('pending') }).strict(),
  StatusSchema.extend({ kind: z.literal('synced') }).strict(),
  StatusSchema.extend({ kind: z.literal('degraded'), reason: MemoryFailureSchema }).strict()
])
