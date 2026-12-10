import { createHash } from 'node:crypto'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress,
  type OrcaSessionAddress,
  type OrcaSessionId
} from '../agent-session/identity/orca-session-address'

export function buildLocalDispatchShortId(dispatchId: string): string {
  const cleaned = dispatchId.replace(/[^a-zA-Z0-9]/g, '').toLowerCase()
  return (cleaned.slice(0, 8) || 'dispatch').padEnd(8, '0')
}

export function buildLocalDispatchWorktreeName(dispatchId: string, attemptNumber = 1): string {
  const base = `pa-${buildLocalDispatchShortId(dispatchId)}`
  return attemptNumber > 1 ? `${base}-a${attemptNumber}` : base
}

export function buildLocalDispatchBranchName(dispatchId: string, attemptNumber = 1): string {
  const base = `orca-pa/${buildLocalDispatchShortId(dispatchId)}`
  return attemptNumber > 1 ? `${base}-a${attemptNumber}` : base
}

export function buildExternalDispatchKey(dispatchId: string, attemptId: string): string {
  return `project-assistant:${dispatchId}:${attemptId}`
}

export function deriveDispatchCoordinatorUuid(dispatchId: string, attemptId: string): string {
  const hex = createHash('sha256')
    .update(`orca-project-assistant-coordinator:${dispatchId}:${attemptId}`)
    .digest('hex')
  const versioned = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
  return versioned
}

export function deriveDispatchCoordinatorIdentity(
  dispatchId: string,
  attemptId: string
): {
  orcaSessionId: OrcaSessionId
  address: OrcaSessionAddress
} {
  const uuid = deriveDispatchCoordinatorUuid(dispatchId, attemptId)
  const orcaSessionId = createOrcaSessionId(() => uuid)
  return {
    orcaSessionId,
    address: formatOrcaSessionAddress(orcaSessionId)
  }
}
