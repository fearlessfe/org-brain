import type { Pool } from 'pg'
import { z } from 'zod'
import { ProjectIdSchema, SubjectSchema } from '@orca-cloud/project-assistant-contract'
import {
  PanelBodySchema,
  PanelEntitySchema,
  panelPage,
  readPanelList,
  type PanelCore
} from './memory-panel-core.js'

const MembershipSchema = z.object({
  projectId: ProjectIdSchema,
  name: z.string(),
  description: z.string(),
  owner: SubjectSchema,
  role: z.enum(['owner', 'member']),
  status: z.enum(['active', 'archived']),
  updatedAt: z.coerce.date()
})
export async function readPanelMemberships(pool: Pool, subject: string) {
  const result = await pool.query<Record<string, unknown>>(
    `SELECT p.id AS "projectId",p.name,p.description,p.owner_subject AS owner,
     pm.role,p.status,p.updated_at AS "updatedAt" FROM project_assistant.project_members pm
     JOIN project_assistant.projects p ON p.id=pm.project_id
     WHERE pm.subject=$1 AND pm.status='active' ORDER BY p.position LIMIT 1001`,
    [subject]
  )
  const memberships = z.array(MembershipSchema).max(1000).parse(result.rows)
  return memberships
}
type Memberships = Awaited<ReturnType<typeof readPanelMemberships>>
export type PanelReadContext = {
  pool: Pool
  core: PanelCore
  subject: string
  userKey: string
  signal: AbortSignal
  memberships: Memberships
}
function requireTeam(input: PanelReadContext, teamId: string) {
  const membership = input.memberships.find(
    (item) => `${input.core.config.teamPrefix}${item.projectId}` === teamId
  )
  if (!membership) throw new Error('Panel access denied')
  return membership
}
export function requirePanelEntity(input: PanelReadContext, value: unknown) {
  const entity = PanelEntitySchema.parse(value)
  requireTeam(input, entity.team_id)
  if (entity.visibility && entity.visibility !== 'team' && entity.owner_user_id !== input.subject)
    throw new Error('Panel private resource denied')
  return entity
}
async function getEntity(input: PanelReadContext, action: 'agent' | 'asset', id: unknown) {
  const entityId = z.string().min(1).max(512).parse(id)
  const value = await input.core.request(
    `/v3/meta/${action}/get`,
    { [`${action}_id`]: entityId },
    input.signal,
    input.userKey
  )
  return requirePanelEntity(input, value)
}
export async function panelReadMetadata(
  input: PanelReadContext,
  action: string,
  body: z.infer<typeof PanelBodySchema>
): Promise<unknown> {
  const request = (name: string, data: unknown) =>
    input.core.request(`/v3/meta/${name}`, data, input.signal, input.userKey)
  if (action === 'team/list') {
    const items = input.memberships
      .map((item) => ({
        team_id: `${input.core.config.teamPrefix}${item.projectId}`,
        name: item.name,
        description: item.description,
        owner_user_id: item.owner,
        status: item.status,
        created_at: item.updatedAt.toISOString(),
        updated_at: item.updatedAt.toISOString(),
        metadata_json: '{}'
      }))
      .filter((item) => !body.name || item.name === body.name)
    return panelPage(items, body)
  }
  if (action === 'team/get') {
    const teamId = z.string().parse(body.team_id)
    requireTeam(input, teamId)
    return requirePanelEntity(input, await request(action, { team_id: teamId }))
  }
  if (action === 'team-member/list' || action === 'team-member/get' || action === 'user/list') {
    const teamId = z.string().parse(body.team_id)
    const membership = requireTeam(input, teamId)
    const result = await input.pool.query<Record<string, unknown>>(
      `SELECT subject,role FROM project_assistant.project_members WHERE project_id=$1 AND status='active' ORDER BY subject LIMIT 1001`,
      [membership.projectId]
    )
    const members = z
      .array(z.object({ subject: z.string().uuid(), role: z.enum(['owner', 'member']) }))
      .max(1000)
      .parse(result.rows)
    if (action === 'user/list') {
      const users = await readPanelList({ ...input, action, body: { team_id: teamId } })
      return panelPage(
        users.filter((user) => members.some((member) => member.subject === user.user_id)),
        body
      )
    }
    const items = members.map((member) => ({
      id: `${teamId}:${member.subject}`,
      team_id: teamId,
      user_id: member.subject,
      role: member.role === 'owner' ? 'admin' : 'member',
      status: 'active',
      username: `Orca ${member.subject}`,
      joined_at: membership.updatedAt.toISOString()
    }))
    if (action.endsWith('/get')) {
      const item = items.find((member) => member.user_id === body.user_id)
      if (!item) throw new Error('Panel member denied')
      return item
    }
    return panelPage(items, body)
  }
  if (action === 'user/get') {
    if (body.user_id !== input.subject) throw new Error('Panel user denied')
    return request(action, { user_id: input.subject })
  }
  if (action === 'task/list' || action === 'participation-log/list') {
    const teamId = z.string().parse(body.team_id)
    requireTeam(input, teamId)
    const items = await readPanelList({
      ...input,
      action,
      body: {
        ...body,
        team_id: teamId,
        [action === 'task/list' ? 'creator_user_id' : 'user_id']: input.subject
      }
    })
    return panelPage(
      items.filter(
        (item) =>
          item.team_id === teamId &&
          item[action === 'task/list' ? 'creator_user_id' : 'user_id'] === input.subject
      ),
      body
    )
  }
  if (action === 'agent/get') return getEntity(input, 'agent', body.agent_id)
  if (action === 'asset/get') return getEntity(input, 'asset', body.asset_id)
  if (action === 'agent/list' || action === 'asset/list' || action === 'asset/list-accessible') {
    const teamId = z.string().parse(body.team_id)
    requireTeam(input, teamId)
    const items = await readPanelList({
      ...input,
      action,
      body: {
        ...body,
        team_id: teamId,
        ...(action === 'asset/list-accessible' ? { user_id: input.subject, action: 'read' } : {})
      }
    })
    return panelPage(
      items.filter((item) => {
        const entity = PanelEntitySchema.parse(item)
        return (
          entity.team_id === teamId &&
          (entity.visibility === 'team' || entity.owner_user_id === input.subject)
        )
      }),
      body
    )
  }
  if (action === 'agent-fixed-asset/list' || action === 'agent-fixed-asset/list-with-detail') {
    await getEntity(input, 'agent', body.agent_id)
    const items = await readPanelList({
      ...input,
      action: 'agent-fixed-asset/list',
      body: { agent_id: body.agent_id }
    })
    const visible = []
    for (const item of items) {
      const asset = await input.core.request(
        '/v3/meta/asset/get',
        { asset_id: z.string().parse(item.asset_id) },
        input.signal,
        input.userKey
      )
      const entity = PanelEntitySchema.parse(asset)
      if (entity.visibility === 'team' || entity.owner_user_id === input.subject) {
        requirePanelEntity(input, entity)
        visible.push(action.endsWith('list-with-detail') ? { ...item, ...entity } : item)
      }
    }
    return panelPage(visible, body)
  }
  if (action === 'agent-fixed-asset/summary-by-agents') {
    const ids = z.array(z.string()).max(100).parse(body.agent_ids)
    for (const id of ids) await getEntity(input, 'agent', id)
    return {
      items: ids.map((agent_id) => ({
        agent_id,
        counts: { skill: 0, llm_wiki: 0, code_graph: 0, chat_memory: 0 }
      }))
    }
  }
  if (action === 'acl/check') {
    await getEntity(input, 'asset', body.asset_id)
    return { allowed: body.action === 'read' || body.action === 'use', reason: 'orca-authority' }
  }
  throw new Error('Panel operation denied')
}
