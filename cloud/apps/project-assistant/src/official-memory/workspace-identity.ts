import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { requireClaim } from '../generation/generation-claims.js'
import { fail } from '../project-domain/domain-error.js'
import type { ConversationId } from '@orca-cloud/project-assistant-contract'
import type { GenerationClaim } from '../ports/generation.js'
import type { OfficialMemoryConfiguration } from './configuration.js'
import type { OfficialServiceClient } from './service-client.js'
import { findOrCreateMeta, provisionUser } from './provisioning.js'

export type TencentBinding = {
  userKey: string
  teamId: string
  agentId: string
  taskId: string
  conversationId: string
}

export async function ensureTencentBinding(options: {
  pool: Pool
  config: OfficialMemoryConfiguration
  services: OfficialServiceClient
  claim: GenerationClaim
  conversationId: ConversationId
  signal: AbortSignal
}): Promise<TencentBinding> {
  const authorize = async (client: PoolClient) => {
    const { project, record } = await requireClaim(client, options.claim)
    if (record.turn.conversationId !== options.conversationId) fail('not-found')
    return project
  }
  const project = await domainTransaction(options.pool, authorize)
  const client = await options.pool.connect()
  let discard = true
  try {
    // Session locks serialize remote creation across instances without locking the project row.
    const subjects = [...new Set([project.owner, options.claim.identity.subject])].sort()
    for (const key of [
      `tencent-proxy:${project.id}`,
      ...subjects.map((s) => `tencent-user:${s}`)
    ]) {
      await client.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [key])
    }
    options.signal.throwIfAborted()
    const owner = await provisionUser({ ...options, client, subject: project.owner })
    const user =
      options.claim.identity.subject === project.owner
        ? owner
        : await provisionUser({ ...options, client, subject: options.claim.identity.subject })
    const saved = await client.query<Record<string, unknown>>(
      'SELECT team_id,agent_id FROM project_assistant.tencent_proxy_workspaces WHERE project_id=$1',
      [project.id]
    )
    let workspace: { team_id: string; agent_id: string }
    if (saved.rows[0])
      workspace = z.object({ team_id: z.string(), agent_id: z.string() }).parse(saved.rows[0])
    else {
      const name = `orca:${project.id}`
      const team = z.object({ team_id: z.string() }).parse(
        await findOrCreateMeta({
          ...options,
          userKey: owner.userKey,
          entity: 'team',
          name,
          filter: { user_id: owner.userId, name },
          create: { owner_user_id: owner.userId }
        })
      )
      const agent = z.object({ agent_id: z.string() }).parse(
        await findOrCreateMeta({
          ...options,
          userKey: owner.userKey,
          entity: 'agent',
          name,
          filter: { team_id: team.team_id, name },
          create: { team_id: team.team_id, owner_user_id: owner.userId, visibility: 'restricted' }
        })
      )
      workspace = { team_id: team.team_id, agent_id: agent.agent_id }
    }
    const savedTask = await client.query<Record<string, unknown>>(
      'SELECT task_id FROM project_assistant.tencent_proxy_tasks WHERE conversation_id=$1',
      [options.conversationId]
    )
    let taskId: string
    if (savedTask.rows[0])
      taskId = z.object({ task_id: z.string() }).parse(savedTask.rows[0]).task_id
    else {
      const task = z.object({ task_id: z.string() }).parse(
        await findOrCreateMeta({
          ...options,
          userKey: owner.userKey,
          entity: 'task',
          name: `orca:${project.id}`,
          filter: { team_id: workspace.team_id },
          create: {
            team_id: workspace.team_id,
            creator_user_id: owner.userId,
            linked_agents: [{ agent_id: workspace.agent_id }]
          }
        })
      )
      taskId = task.task_id
    }
    await client.query('BEGIN')
    const current = await authorize(client)
    if (current.owner !== project.owner) fail('not-found')
    if (!saved.rowCount)
      await client.query(
        'INSERT INTO project_assistant.tencent_proxy_workspaces(project_id,team_id,agent_id) VALUES($1,$2,$3)',
        [project.id, workspace.team_id, workspace.agent_id]
      )
    if (!savedTask.rowCount)
      await client.query(
        'INSERT INTO project_assistant.tencent_proxy_tasks(conversation_id,task_id) VALUES($1,$2)',
        [options.conversationId, taskId]
      )
    // Granting remote membership must serialize with revocation.
    if (user.userId !== owner.userId) {
      await options.services.request(
        'core',
        '/v3/meta/team-member/add',
        {
          team_id: workspace.team_id,
          user_id: user.userId,
          role: 'member',
          status: 'active'
        },
        { signal: options.signal, userKey: owner.userKey }
      )
    }
    await client.query('COMMIT')
    await client.query('SELECT pg_advisory_unlock_all()')
    discard = false
    return {
      userKey: user.userKey,
      teamId: workspace.team_id,
      agentId: workspace.agent_id,
      taskId,
      conversationId: options.conversationId
    }
  } finally {
    client.release(discard)
  }
}
