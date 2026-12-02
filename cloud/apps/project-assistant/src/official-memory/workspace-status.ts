import {
  OfficialMemoryStatusSchema,
  MemoryIndexStatusSchema
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'

export async function officialMemoryStatus(
  client: PoolClient,
  projectId: string,
  subject: string,
  codeGraph = false
) {
  const rows = await client.query(
    `SELECT c.id AS "conversationId",t.task_id,
      c.resource_id = 'project-assistant:workspace-agent:' || c.project_id::text AS workspace_agent FROM project_assistant.conversations c
    JOIN project_assistant.visible_room_members reader ON reader.conversation_id=c.id AND reader.subject=$2
    LEFT JOIN project_assistant.tencent_proxy_tasks t ON t.conversation_id=c.id
    WHERE c.project_id=$1 ORDER BY c.id`,
    [projectId, subject]
  )
  return OfficialMemoryStatusSchema.parse({
    protocol: 'orca-tencent-agent-memory-v1',
    mode: 'official',
    generation: 1,
    scopes: rows.rows.map((row) => ({
      conversationId: row.conversationId,
      state: row.task_id ? 'ready' : 'pending',
      generation: 1,
      cursor: 0,
      failure: null,
      capabilities: {
        chatMemory: Boolean(row.task_id),
        skill: false,
        wiki: false,
        codeGraph: Boolean(codeGraph && row.task_id && row.workspace_agent)
      }
    }))
  })
}

export async function readOfficialMemoryIndexStatus(
  _client: PoolClient,
  _projectId: string,
  contextVersion: number
) {
  return MemoryIndexStatusSchema.parse({
    kind: 'degraded',
    reason: 'unsupported',
    contextVersion,
    cleanup: { kind: 'degraded', reason: 'unverified' }
  })
}
