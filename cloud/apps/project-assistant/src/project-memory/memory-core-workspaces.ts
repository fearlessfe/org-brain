import { z } from 'zod'
import { SubjectSchema } from '@orca-cloud/project-assistant-contract'
import { MemoryCoreConfigSchema, type MemoryCoreConfig } from './memory-core-contract.js'
import { createMemoryCoreHttp, MemoryCoreFailure } from './memory-core-http.js'
import type { WorkspaceMemoryPort } from './workspace-memory-contract.js'

const AppliedSchema = z.object({
  protocol: z.literal('orca-workspace-v1'),
  revision: z.number().int().positive()
})
const KeySchema = z.object({ user_id: SubjectSchema, user_key: z.string().min(1).max(4096) })

export function createMemoryCoreWorkspaces(input: MemoryCoreConfig) {
  const config = MemoryCoreConfigSchema.parse(input)
  const request = createMemoryCoreHttp(config)
  return {
    config,
    request,
    async reconcile(snapshot, signal) {
      const result = AppliedSchema.parse(
        await request(
          '/v3/internal/orca-workspace/reconcile',
          {
            ...snapshot,
            teamPrefix: config.teamPrefix
          },
          signal
        )
      )
      if (result.revision < snapshot.revision) throw new MemoryCoreFailure('unavailable')
    },
    async userKey(subject: string, signal: AbortSignal) {
      const result = KeySchema.parse(
        await request(
          '/v3/internal/orca-workspace/user-key',
          {
            subject: SubjectSchema.parse(subject)
          },
          signal
        )
      )
      if (result.user_id !== subject) throw new MemoryCoreFailure('invalid-source')
      return result
    }
  } satisfies WorkspaceMemoryPort & {
    config: typeof config
    request: typeof request
    userKey(subject: string, signal: AbortSignal): Promise<z.infer<typeof KeySchema>>
  }
}
