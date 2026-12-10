import { ExecutionAgentSchema, HostCapabilitiesSchema } from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'

type ExecutionAgent = (typeof ExecutionAgentSchema.options)[number]

export function v2HostCapabilities(options: {
  readyRepositoryIds: readonly string[]
  hostKind: 'desktop' | 'cli'
  agents?: readonly ExecutionAgent[]
}) {
  return HostCapabilitiesSchema.parse({
    agents: [...(options.agents ?? ['codex'])],
    checkedAt: new Date().toISOString(),
    hostKind: options.hostKind,
    dispatchProtocolV2: true,
    readyRepositoryIds: [...options.readyRepositoryIds]
  })
}

export async function readDispatchRevocationStopState(
  pool: Pool,
  dispatchId: string
): Promise<{ delivered: boolean; stopped: boolean } | undefined> {
  return (
    await pool.query<{ delivered: boolean; stopped: boolean }>(
      `SELECT revocation_delivered_at IS NOT NULL AS delivered,
              revocation_stopped_at IS NOT NULL AS stopped
       FROM project_assistant.local_agent_dispatches WHERE id = $1`,
      [dispatchId]
    )
  ).rows[0]
}
