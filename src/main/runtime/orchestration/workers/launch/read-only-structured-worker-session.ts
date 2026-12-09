import { isOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { canonicalOrcaSessionId } from '../../addressing/session-lineage/canonical-orca-session-id'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { structuredWorkerProcessIncarnation } from '../../terminal-authority/structured-sessions/structured-worker-incarnation'

// Never evicted: dropping a live entry before its Dispatch row is stamped would fail open.
const readOnlyRootSessions = new Set<string>()

/** Register a read-only structured worker session before attach/launch and return a cleanup callback for failed pre-commit starts. */
export function markReadOnlyStructuredWorkerSession(sessionId: string): () => void {
  readOnlyRootSessions.add(sessionId)
  return () => {
    readOnlyRootSessions.delete(sessionId)
  }
}

export function clearReadOnlyStructuredWorkerRegistryForTests(): void {
  readOnlyRootSessions.clear()
}

export function isReadOnlyStructuredWorkerSession(
  sessionId: string,
  db: OrchestrationDb | null | undefined
): boolean {
  const rootSessionId = isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : sessionId
  if (readOnlyRootSessions.has(rootSessionId)) {
    return true
  }
  if (!db || !('db' in db) || typeof db.db?.prepare !== 'function') {
    return false
  }
  const row = db.db
    .prepare(
      `SELECT 1
       FROM dispatch_contexts dc
       JOIN worker_dispatches w ON w.dispatch_id = dc.id
       WHERE dc.process_incarnation = ?
         AND json_extract(w.start_options, '$.executionPolicy') = 'read-only'
       LIMIT 1`
    )
    .get(structuredWorkerProcessIncarnation(rootSessionId))
  return Boolean(row)
}
