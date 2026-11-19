import { setTimeout as delay } from 'node:timers/promises'
import type { Pool } from 'pg'
import { z } from 'zod'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { requireClaim } from '../generation/generation-claims.js'
import type { GenerationClaim } from '../ports/generation.js'
import type { OfficialMemoryConfiguration } from './configuration.js'
import type { OfficialServiceClient } from './service-client.js'
import { provisionUser } from './provisioning.js'
import { createCodeGraphPanel, Repository } from './code-graph-panel.js'

type Panel = ReturnType<typeof createCodeGraphPanel>
export function codeGraphSession(pool: Pool, claim: GenerationClaim, panel: Panel) {
  async function access() {
    return domainTransaction(pool, (client) => requireClaim(client, claim))
  }
  return {
    bind(repository: z.infer<typeof Repository>) {
      return domainTransaction(pool, async (client) => {
        const { project } = await requireClaim(client, claim)
        if (project.owner !== claim.identity.subject) return { status: 'owner-required' }
        const result = await client.query<{ state: string }>(
          `INSERT INTO project_assistant.code_graph_bindings AS b
             (project_id,repository_url,branch,requested_by) VALUES ($1,$2,$3,$4)
           ON CONFLICT (project_id,repository_url,branch) DO UPDATE SET
             state=CASE WHEN b.state IN ('failed','assigned') THEN 'queued' ELSE b.state END,
             graph_id=CASE WHEN b.state IN ('failed','assigned') THEN NULL ELSE b.graph_id END,
             attempts=0,failure=NULL,next_check=now()
           RETURNING state`,
          [project.id, repository.repositoryUrl, repository.branch, project.owner]
        )
        return { status: result.rows[0]?.state, ...repository }
      })
    },
    async list() {
      const pending = await domainTransaction(pool, async (client) => {
        await requireClaim(client, claim)
        return client.query<{
          repositoryUrl: string
          branch: string
          state: string
          failure: string | null
        }>(
          `SELECT repository_url AS "repositoryUrl",branch,state,failure FROM project_assistant.code_graph_bindings
           WHERE project_id=$1 AND requested_by=$2 AND state <> 'assigned' ORDER BY next_check LIMIT 100`,
          [claim.projectId, claim.identity.subject]
        )
      })
      try {
        return { requests: pending.rows, assigned: await panel.assigned() }
      } catch {
        return { requests: pending.rows, assigned: null, status: 'hub-unavailable' }
      }
    },
    async explore(id: string, query: string) {
      await access()
      return panel.explore(id, query)
    },
    async publicKey() {
      const { project } = await access()
      if (project.owner !== claim.identity.subject) return { status: 'owner-required' }
      return panel.publicKey()
    }
  }
}

export async function processCodeGraphBinding(options: {
  pool: Pool
  config: OfficialMemoryConfiguration
  services: OfficialServiceClient
  url: string
  signal: AbortSignal
  transport?: typeof fetch
}) {
  return domainTransaction(options.pool, async (client) => {
    // Panel allocation replaces the agent's fixed asset list. Serialize Orca allocations per agent.
    const rows = await client.query<{
      project_id: string
      repository_url: string
      branch: string
      requested_by: string
      graph_id: string | null
      state: string
      team_id: string
      agent_id: string
      attempts: number
    }>(`SELECT b.*,w.team_id,w.agent_id FROM project_assistant.code_graph_bindings b
      JOIN project_assistant.tencent_proxy_workspaces w ON w.project_id=b.project_id
      JOIN project_assistant.projects p ON p.id=b.project_id AND p.owner_subject=b.requested_by
      JOIN project_assistant.project_members m ON m.project_id=p.id AND m.subject=b.requested_by
      WHERE b.state IN ('queued','indexing') AND b.next_check <= now() AND p.status='active' AND m.status='active'
      ORDER BY b.next_check LIMIT 1 FOR UPDATE OF w,b SKIP LOCKED FOR SHARE OF p,m SKIP LOCKED`)
    const job = rows.rows[0]
    if (!job) return false
    let id = job.graph_id
    let state = job.state
    let attempts = 0
    let failure: string | null = null
    try {
      const owner = await provisionUser({ ...options, client, subject: job.requested_by })
      const panel = createCodeGraphPanel({
        ...options,
        userKey: owner.userKey,
        agentId: job.agent_id,
        teamId: job.team_id
      })
      const graph = await panel.inspect(
        { repositoryUrl: job.repository_url, branch: job.branch },
        id
      )
      id = graph.code_graph_id
      if (graph.status === 'ready') {
        await panel.assign(id)
        state = 'assigned'
      } else if (graph.status === 'failed' && job.state === 'queued') {
        await panel.sync(id)
        state = 'indexing'
      } else {
        state = graph.status === 'failed' ? 'failed' : 'indexing'
        if (state === 'failed') failure = 'repository-index-failed'
      }
    } catch {
      options.signal.throwIfAborted()
      attempts = job.attempts + 1
      if (attempts >= 6) {
        state = 'failed'
        failure = 'hub-unavailable-or-denied'
      }
    }
    await client.query(
      `UPDATE project_assistant.code_graph_bindings SET graph_id=$4,state=$5,attempts=$6,failure=$8,
       next_check=now()+($7 * interval '1 second') WHERE project_id=$1 AND repository_url=$2 AND branch=$3`,
      [
        job.project_id,
        job.repository_url,
        job.branch,
        id,
        state,
        attempts,
        Math.min(120, 5 * 2 ** attempts),
        failure
      ]
    )
    return true
  })
}

export function createCodeGraphWorker(
  options: Omit<Parameters<typeof processCodeGraphBinding>[0], 'signal'>
) {
  return async (signal: AbortSignal) => {
    try {
      while (!signal.aborted) {
        if (!(await processCodeGraphBinding({ ...options, signal })))
          await delay(2000, undefined, { signal })
      }
    } catch (error) {
      if (!signal.aborted) throw error
    }
  }
}
