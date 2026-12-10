// What each external Dispatch grants the worker that runs it, kept in memory for as long as that
// worker runs: its token is written nowhere, and ends with this app.
import { isOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { BoundedMap } from '../../../../../shared/collections/bounded-map'
import { workerContextMcp, type WorkerContextMcp } from '../../../../mcp-servers/worker-context-mcp'
import { canonicalOrcaSessionId } from '../../addressing/session-lineage/canonical-orca-session-id'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { structuredWorkerProcessIncarnation } from '../../terminal-authority/structured-sessions/structured-worker-incarnation'

const granted = new BoundedMap<string, WorkerContextMcp>({ maxEntries: 200 })

export function grantWorkerContext(externalDispatchKey: string, context: WorkerContextMcp): void {
  granted.set(externalDispatchKey, context)
}

/** Grant only when the dispatch carries both its endpoint and its token; otherwise nothing mounts. */
export function grantWorkerContextToken(
  externalDispatchKey: string,
  url: string | null | undefined,
  token: string | null | undefined
): void {
  if (externalDispatchKey && url && token) {
    granted.set(externalDispatchKey, workerContextMcp(url, token))
  }
}

/** Its worker ended, stopped or was revoked: its agent's next launch gets no context. */
export function revokeWorkerContext(externalDispatchKey: string): void {
  granted.delete(externalDispatchKey)
}

/** The context the newest external Dispatch this worker session runs grants it; null for any other session. */
export function workerContextForSession(
  sessionId: string,
  db: OrchestrationDb | null | undefined
): WorkerContextMcp | null {
  if (!db || !('db' in db) || typeof db.db?.prepare !== 'function') {
    return null
  }
  const rootSessionId = isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : sessionId
  const row: unknown = db.db
    .prepare(
      `SELECT w.external_dispatch_key
       FROM dispatch_contexts dc
       JOIN worker_dispatches w ON w.dispatch_id = dc.id
       WHERE dc.process_incarnation = ? AND w.external_dispatch_key IS NOT NULL
       ORDER BY dc.rowid DESC LIMIT 1`
    )
    .get(structuredWorkerProcessIncarnation(rootSessionId))
  return typeof row === 'object' &&
    row !== null &&
    'external_dispatch_key' in row &&
    typeof row.external_dispatch_key === 'string'
    ? (granted.peek(row.external_dispatch_key) ?? null)
    : null
}
