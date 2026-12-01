import type {
  ContextSource,
  ContextVersion,
  ConversationId,
  Identity,
  ProjectId
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { roomOfPlanVersion } from '../project-domain/plan-roles.js'

export type ContextAudience = {
  client: PoolClient
  identity: Identity
  projectId: ProjectId
  conversationId?: ConversationId
}

function sourceKey(source: ContextSource) {
  if (source.kind === 'message') return source.messageId
  if (source.kind === 'plan') return `${source.planId}:${source.version}`
  return 'manual'
}

export async function visibleContextSources(input: ContextAudience, sources: ContextSource[]) {
  const requested = new Map(
    sources.filter((s) => s.kind !== 'manual').map((s) => [sourceKey(s), s])
  )
  const allowed = new Set(['manual'])
  if (requested.size) {
    const { rows } = await input.client.query<{ key: string }>(
      `WITH requested AS (
        SELECT * FROM jsonb_to_recordset($1::jsonb) AS s(key text, "messageId" uuid, "planId" uuid, version bigint)
      ), origins AS (
        SELECT s.key, m.conversation_id FROM requested s
        JOIN project_assistant.messages m ON m.id=s."messageId"
        JOIN project_assistant.conversation_participants author ON author.id=m.participant_id AND author.kind='user'
        WHERE NOT EXISTS (SELECT 1 FROM project_assistant.withdrawn_messages w WHERE w.message_id=m.id)
        UNION ALL
        SELECT s.key, t.conversation_id FROM requested s
        JOIN project_assistant.plan_versions v ON v.plan_id=s."planId" AND v.version=s.version
        ${roomOfPlanVersion}
        JOIN project_assistant.plans p ON p.id=v.plan_id
        WHERE EXISTS (SELECT 1 FROM project_assistant.plan_versions v ${roomOfPlanVersion}
          JOIN project_assistant.visible_room_members reader ON reader.conversation_id=t.conversation_id
          JOIN project_assistant.conversations latest ON latest.id=t.conversation_id
          WHERE v.plan_id=p.id AND v.version=p.current_version AND reader.subject=$3
          AND ($4::uuid IS NULL OR latest.id=$4 OR latest.is_general OR latest.is_workspace_agent))
      )
      SELECT origins.key FROM origins
      JOIN project_assistant.conversations c ON c.id=origins.conversation_id AND c.project_id=$2
      JOIN project_assistant.visible_room_members reader ON reader.conversation_id=c.id AND reader.subject=$3
      WHERE $4::uuid IS NULL OR c.id=$4 OR c.is_general OR c.is_workspace_agent`,
      [
        JSON.stringify(Array.from(requested, ([key, source]) => ({ key, ...source }))),
        input.projectId,
        input.identity.subject,
        input.conversationId ?? null
      ]
    )
    for (const row of rows) allowed.add(row.key)
  }
  return (source: ContextSource) => allowed.has(sourceKey(source))
}

export function versionSources(version: ContextVersion) {
  const patch = version.change.kind === 'patch' ? version.change.operations : []
  return [...version.entries, ...patch].map((item) => item.source)
}

export async function projectVisibleContext(
  input: ContextAudience,
  version: ContextVersion
): Promise<ContextVersion> {
  const patch = version.change.kind === 'patch' ? version.change.operations : []
  const visible = await visibleContextSources(input, versionSources(version))
  const entries = version.entries.filter((entry) => visible(entry.source))
  const operations = patch.filter((change) => visible(change.source))
  if (entries.length === version.entries.length && operations.length === patch.length)
    return version
  return {
    ...version,
    entries,
    // Older clients require a nonempty patch. An empty visible history uses their initial marker.
    change:
      version.change.kind !== 'patch'
        ? version.change
        : operations.length
          ? { kind: 'patch', operations }
          : { kind: 'initial' }
  }
}
