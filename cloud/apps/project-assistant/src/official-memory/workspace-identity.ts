import type { Pool } from 'pg'
import { z } from 'zod'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { requireClaim } from '../generation/generation-claims.js'
import { requireConversation } from '../project-domain/project-access.js'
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
  conversationId: Parameters<typeof requireConversation>[0]['conversationId']
  signal: AbortSignal
}): Promise<TencentBinding> {
  return domainTransaction(options.pool, async (client) => {
    const { project } = await requireClaim(client, options.claim)
    await requireConversation({
      client,
      identity: options.claim.identity,
      conversationId: options.conversationId,
      write: true
    })
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      `tencent-proxy:${project.id}`
    ])
    for (const subject of [...new Set([project.owner, options.claim.identity.subject])].sort()) {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        `tencent-user:${subject}`
      ])
    }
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
      await client.query(
        'INSERT INTO project_assistant.tencent_proxy_workspaces(project_id,team_id,agent_id) VALUES($1,$2,$3)',
        [project.id, workspace.team_id, workspace.agent_id]
      )
    }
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
      await client.query(
        'INSERT INTO project_assistant.tencent_proxy_tasks(conversation_id,task_id) VALUES($1,$2)',
        [options.conversationId, taskId]
      )
    }
    return {
      userKey: user.userKey,
      teamId: workspace.team_id,
      agentId: workspace.agent_id,
      taskId,
      conversationId: options.conversationId
    }
  })
}
