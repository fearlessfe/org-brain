import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { MetadataService } from '../metadata/service/metadata-service.js'
import type { IMetadataStore } from '../metadata/store/interface.js'
import { isUserKeyExpired } from '../metadata/utils/user-key.js'

const MemberSchema = z
  .object({
    subject: z.string().uuid(),
    role: z.enum(['owner', 'member']),
    status: z.enum(['active', 'revoked']),
    displayName: z.string().min(1).max(200),
    accountStatus: z.enum(['active', 'inactive']),
    accountCheckedAt: z.string().datetime().optional()
  })
  .strict()
const SnapshotSchema = z
  .object({
    protocol: z.literal('orca-workspace-v1'),
    projectId: z.string().uuid(),
    teamPrefix: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[a-zA-Z0-9:_-]+$/)
      .default('orca-project-assistant-'),
    revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    name: z.string().min(1).max(200),
    description: z.string().max(4000),
    status: z.enum(['active', 'archived']),
    ownerSubject: z.string().uuid(),
    members: z.array(MemberSchema).min(1).max(1000)
  })
  .strict()
  .refine(
    (value) =>
      new Set(value.members.map((member) => member.subject)).size === value.members.length &&
      value.members.filter((member) => member.role === 'owner').length === 1 &&
      value.members.some(
        (member) => member.role === 'owner' && member.subject === value.ownerSubject
      )
  )
const WatermarkSchema = z.object({
  revision: z.number().int().positive(),
  hash: z.string(),
  state: z.enum(['pending', 'applied'])
})
const MetadataSchema = z
  .object({
    orca_workspace_v1: WatermarkSchema.optional(),
    orca_account_checked_at: z.string().datetime().optional()
  })
  .passthrough()
const queues = new WeakMap<IMetadataStore, Promise<void>>()

export class OrcaWorkspaceFailure extends Error {
  constructor(readonly status: 400 | 409 | 503) {
    super('Workspace registry reconciliation unavailable')
  }
}

function metadata(value: string) {
  try {
    return MetadataSchema.parse(JSON.parse(value))
  } catch {
    throw new OrcaWorkspaceFailure(409)
  }
}

async function serialized<T>(store: IMetadataStore, operation: () => Promise<T>): Promise<T> {
  const previous = queues.get(store) ?? Promise.resolve()
  let release: () => void = () => {}
  const current = new Promise<void>((resolve) => {
    release = resolve
  })
  queues.set(store, current)
  await previous
  try {
    return await operation()
  } finally {
    release()
    if (queues.get(store) === current) {
      queues.delete(store)
    }
  }
}

async function reconcileUser(store: IMetadataStore, member: z.infer<typeof MemberSchema>) {
  let user = await store.getUserById(member.subject)
  if (!user) {
    try {
      user = await store.createUser({
        user_id: member.subject,
        auth_provider: 'orca',
        external_id: member.subject,
        username: member.subject,
        display_name: member.displayName,
        status: member.accountStatus,
        user_type: 'normal',
        metadata_json: JSON.stringify(
          member.accountCheckedAt ? { orca_account_checked_at: member.accountCheckedAt } : {}
        )
      })
    } catch {
      user = await store.getUserById(member.subject)
      if (!user) {
        throw new OrcaWorkspaceFailure(503)
      }
    }
  }
  if (user.user_type !== 'normal') {
    throw new OrcaWorkspaceFailure(409)
  }
  const current = metadata(user.metadata_json)
  if (
    current.orca_account_checked_at &&
    (!member.accountCheckedAt ||
      Date.parse(member.accountCheckedAt) < Date.parse(current.orca_account_checked_at))
  ) {
    return
  }
  await store.updateUser(member.subject, {
    display_name: member.displayName,
    status: member.accountStatus,
    metadata_json: JSON.stringify({
      ...current,
      ...(member.accountCheckedAt ? { orca_account_checked_at: member.accountCheckedAt } : {})
    })
  })
}

async function reconcileMembers(
  store: IMetadataStore,
  teamId: string,
  snapshot: z.infer<typeof SnapshotSchema>
) {
  const retained = new Set<string>()
  for (const member of snapshot.members) {
    if (
      member.status === 'active' &&
      (await store.getUserById(member.subject))?.status === 'active'
    ) {
      retained.add(member.subject)
    }
  }
  const current = []
  for (let offset = 0; ; offset += 100) {
    const page = await store.listTeamMembers(teamId, { limit: 100, offset })
    current.push(...page.items)
    if (offset + page.items.length >= page.total) {
      break
    }
    if (offset >= 9900 || page.items.length === 0) {
      throw new OrcaWorkspaceFailure(503)
    }
  }
  for (const member of current) {
    if (!retained.has(member.user_id)) {
      await store.removeTeamMember(teamId, member.user_id)
    }
  }
  for (const member of snapshot.members) {
    if (!retained.has(member.subject)) {
      continue
    }
    await store.addTeamMember({
      team_id: teamId,
      user_id: member.subject,
      role: member.role === 'owner' ? 'admin' : 'member',
      status: 'active'
    })
  }
}

export async function reconcileOrcaWorkspace(service: MetadataService, input: unknown) {
  const parsed = SnapshotSchema.safeParse(input)
  if (!parsed.success) {
    throw new OrcaWorkspaceFailure(400)
  }
  const snapshot = parsed.data
  const teamId = `${snapshot.teamPrefix}${snapshot.projectId}`
  const agentId = `project-assistant:${snapshot.projectId}`
  const hash = createHash('sha256')
    .update(
      JSON.stringify({
        ...snapshot,
        members: [...snapshot.members]
          .sort((a, b) => a.subject.localeCompare(b.subject))
          .map(({ subject, role, status }) => ({ subject, role, status }))
      })
    )
    .digest('hex')
  const store = service.rawStore
  return serialized(store, async () => {
    const existing = await store.getTeamById(teamId)
    const priorMetadata = existing ? metadata(existing.metadata_json) : {}
    const prior = priorMetadata.orca_workspace_v1
    if (existing && !prior && existing.owner_user_id !== snapshot.ownerSubject) {
      throw new OrcaWorkspaceFailure(409)
    }
    if (
      prior &&
      (prior.revision > snapshot.revision ||
        (prior.revision === snapshot.revision && prior.hash !== hash))
    ) {
      throw new OrcaWorkspaceFailure(409)
    }
    const watermark = { revision: snapshot.revision, hash, state: 'pending' as const }
    const desired = {
      owner_user_id: snapshot.ownerSubject,
      name: snapshot.name,
      description: snapshot.description,
      status: snapshot.status,
      metadata_json: JSON.stringify({ ...priorMetadata, orca_workspace_v1: watermark })
    }
    // Persist the revision before any grants so an older retry cannot restore access.
    await (existing
      ? store.updateTeam(teamId, desired)
      : store.createTeam({ team_id: teamId, ...desired }))
    for (const member of snapshot.members) {
      await reconcileUser(store, member)
    }
    await reconcileMembers(store, teamId, snapshot)
    const agent = await store.getAgentById(agentId)
    if (
      agent &&
      (agent.team_id !== teamId || (!prior && agent.owner_user_id !== snapshot.ownerSubject))
    ) {
      throw new OrcaWorkspaceFailure(409)
    }
    const agentPatch = {
      owner_user_id: snapshot.ownerSubject,
      name: `${snapshot.name} · Default Agent`,
      description: snapshot.description,
      status: snapshot.status === 'active' ? ('active' as const) : ('inactive' as const),
      visibility: 'team' as const
    }
    await (agent
      ? store.updateAgent(agentId, agentPatch)
      : store.createAgent({
          agent_id: agentId,
          team_id: teamId,
          ...agentPatch
        }))
    await service.ensureChatMemoryAsset({ team_id: teamId, agent_id: agentId })
    await store.updateTeam(teamId, {
      metadata_json: JSON.stringify({
        ...priorMetadata,
        orca_workspace_v1: { ...watermark, state: 'applied' }
      })
    })
    return {
      protocol: snapshot.protocol,
      projectId: snapshot.projectId,
      revision: snapshot.revision,
      team_id: teamId,
      agent_id: agentId
    }
  })
}

export async function getOrcaWorkspaceUserKey(service: MetadataService, input: unknown) {
  const parsed = z.object({ subject: z.string().uuid() }).strict().safeParse(input)
  if (!parsed.success) {
    throw new OrcaWorkspaceFailure(400)
  }
  const user = await service.rawStore.getUserById(parsed.data.subject)
  const key = await service.rawStore.getDefaultUserKey(parsed.data.subject)
  if (
    !user ||
    user.user_type !== 'normal' ||
    user.status !== 'active' ||
    !key ||
    key.status !== 'active' ||
    isUserKeyExpired(key.expires_at)
  ) {
    throw new OrcaWorkspaceFailure(409)
  }
  return { user_id: user.user_id, user_key: key.key_value }
}
