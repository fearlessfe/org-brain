import { z } from 'zod'
import type { Pool } from 'pg'
import {
  OfficialMemoryCommandSchema,
  ProjectIdSchema,
  type Identity
} from '@orca-cloud/project-assistant-contract'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { requireProject } from '../project-domain/project-access.js'
import { domainResult, fail } from '../project-domain/domain-error.js'
import { officialMemoryStatus } from './workspace-status.js'

export function createOfficialMemoryControl(options: { pool: Pool; codeGraph?: boolean }) {
  return {
    status(input: { identity: Identity; projectId: string }) {
      return domainResult(() =>
        domainTransaction(options.pool, async (client) => {
          await requireProject({
            client,
            identity: input.identity,
            projectId: ProjectIdSchema.parse(input.projectId)
          })
          return officialMemoryStatus(
            client,
            input.projectId,
            input.identity.subject,
            options.codeGraph
          )
        })
      )
    },
    command(input: {
      identity: Identity
      command: z.infer<typeof OfficialMemoryCommandSchema>
      signal: AbortSignal
    }) {
      return domainResult(() =>
        domainTransaction(options.pool, async (client) => {
          const command = OfficialMemoryCommandSchema.parse(input.command)
          await requireProject({
            client,
            identity: input.identity,
            projectId: command.projectId,
            write: true
          })
          fail('unsupported-capability')
        })
      )
    }
  }
}
export type OfficialMemoryControl = ReturnType<typeof createOfficialMemoryControl>
