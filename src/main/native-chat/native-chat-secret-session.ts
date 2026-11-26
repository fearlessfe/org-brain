import { agentSessionLeaseAdmitsWriter } from '../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { getStructuredAgentSessionHost } from './agent-session-wire/host/structured-agent-session-registry'
import { structuredWorkerHostScope } from '../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'

export function liveSecretSessionRecord(sessionId: string) {
  const host = getStructuredAgentSessionHost()
  const record = host?.deps.store.getRecord(sessionId)
  return host?.hasSession(sessionId) &&
    record &&
    structuredWorkerHostScope(record.location) &&
    agentSessionLeaseAdmitsWriter(record.lease)
    ? record
    : null
}

export function liveSecretRequestSession(sessionId: string) {
  return liveSecretSessionRecord(sessionId)?.lease ?? null
}
