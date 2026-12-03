import { randomUUID } from 'node:crypto'
import {
  canonicalCloneKey,
  WorkspaceRepositoriesSchema
} from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import { requireClaim } from '../generation/generation-claims.js'
import { assertProjectCanArchive } from '../generation/turn-commands.js'
import type { GenerationClaim } from '../ports/generation.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { updateProject } from './projects.js'
import { recordProjectChange } from '../project-notifications/project-changes.js'
import { checkedCheckout } from '../conversation-agent/context-extraction.js'
import type { WorkspaceRepositoryStatus } from '../conversation-agent/workspace-repository-tool.js'

export function addClaimedWorkspaceRepository(pool: Pool, claim: GenerationClaim, literal: string) {
  return domainTransaction<WorkspaceRepositoryStatus>(pool, async (client) => {
    const { project, record } = await requireClaim(client, claim)
    if (record.turn.mode.kind !== 'chat') return 'unavailable'
    if (project.owner !== claim.identity.subject) return 'owner-required'
    const {
      rows: [row]
    } = await client.query<{ repositories: string[]; text: string }>(
      'SELECT p.repositories, m.text FROM project_assistant.projects p JOIN project_assistant.messages m ON m.id=$2 WHERE p.id=$1',
      [project.id, record.turn.messageId]
    )
    const url = row && checkedCheckout({ repositoryUrl: literal }, row.text)?.repositoryUrl
    if (!row || !url) return 'repository-url-required'
    const key = canonicalCloneKey(url)
    if (row.repositories.some((existing) => canonicalCloneKey(existing) === key))
      return 'already-added'
    const next = WorkspaceRepositoriesSchema.safeParse([...row.repositories, url])
    if (!next.success) return 'limit-reached'
    await updateProject(
      client,
      claim.identity,
      {
        projectId: project.id,
        expectedRevision: project.revision,
        requestId: randomUUID(),
        change: { kind: 'repositories', repositories: next.data }
      },
      assertProjectCanArchive,
      recordProjectChange
    )
    return 'added'
  })
}
