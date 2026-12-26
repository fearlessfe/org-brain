import {
  classifyExecutionHostHttpResponse,
  parseExecutionHostJsonSafe,
  revocationStopEvidence
} from '../project-assistant/execution-host-revocation-classifier'
import {
  ClaimedLocalDispatchPayloadSchema,
  extractRevokedDispatches,
  PollDispatchesPayloadSchema,
  readDispatchErrorCodeAndMessage,
  ReconcileDispatchPayloadSchema,
  type ClaimedLocalDispatchPayload,
  type LocalDispatchHostAuth,
  type LocalDispatchProtocolClient,
  type LocalDispatchTransportResponse,
  type RevokedDispatchNotice
} from './local-dispatch-protocol-types'

export {
  ClaimedLocalDispatchPayloadSchema,
  PollDispatchesPayloadSchema,
  ReconcileDispatchPayloadSchema,
  type ClaimedLocalDispatchPayload,
  type LocalDispatchHostAuth,
  type LocalDispatchProtocolClient,
  type LocalDispatchTransportResponse,
  type RevokedDispatchNotice
}

const REQUEST_TIMEOUT_MS = 15_000

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  )
}

export function createLocalDispatchProtocolClient(
  getAuth: () => LocalDispatchHostAuth | null,
  requestFn: typeof fetch = fetch
): LocalDispatchProtocolClient {
  async function post<T>(
    body: Record<string, unknown>,
    options: {
      isHostLevel: boolean
      dispatchId?: string
      parse: (payload: unknown) => T
      signal: AbortSignal
    }
  ): Promise<LocalDispatchTransportResponse<T>> {
    const auth = getAuth()
    if (!auth || options.signal.aborted) {
      return { kind: 'aborted' }
    }
    try {
      const response = await requestFn(auth.endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ workerId: auth.workerId, ...body }),
        signal: AbortSignal.any([options.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
      })
      if (options.signal.aborted) {
        return { kind: 'aborted' }
      }
      const payload = parseExecutionHostJsonSafe(await response.text())
      const { code, message } = readDispatchErrorCodeAndMessage(payload)

      if (response.status === 409 && code === 'attempt-conflict') {
        return {
          kind: 'attempt-conflict',
          message: message ?? 'Fencing conflict: stale claimEpoch'
        }
      }
      if (response.status === 400 && (code === 'invalid-input' || code === null)) {
        return { kind: 'unsupported' }
      }

      const classified = classifyExecutionHostHttpResponse({
        requestKind: options.isHostLevel ? 'poll' : 'observe',
        requestRunId: options.dispatchId,
        status: response.status,
        ok: response.ok,
        payload,
        allowLegacyFallback: options.isHostLevel
      })

      if (classified.kind === 'legacy-protocol') {
        return { kind: 'unsupported' }
      }
      if (classified.kind === 'host-revoked') {
        return {
          kind: 'host-revoked',
          code: classified.code,
          message: classified.message,
          explicitRevocation: classified.explicitRevocation
        }
      }
      if (classified.kind === 'run-revoked') {
        const ids =
          classified.runIds.length > 0
            ? classified.runIds
            : options.dispatchId
              ? [options.dispatchId]
              : []
        return {
          kind: 'dispatch-revoked',
          dispatchIds: ids,
          code: classified.code,
          message: classified.message
        }
      }
      if (classified.kind === 'retry-error') {
        return classified
      }
      return {
        kind: 'ok',
        data: options.parse(classified.payload),
        revokedDispatches: extractRevokedDispatches(classified.payload, classified.revokedRunIds)
      }
    } catch (error) {
      if (options.signal.aborted || isAbortError(error)) {
        return { kind: 'aborted' }
      }
      return {
        kind: 'retry-error',
        message: (error instanceof Error ? error.message : 'Dispatch transport failed').slice(
          0,
          512
        )
      }
    }
  }

  let supportsProjectWorkspace = true
  let supportsTemporaryWorkspace = true
  return {
    async pollDispatches(input) {
      const { projectWorkspace, ...withoutProject } = input.capabilities
      const { temporaryWorkspaceAgents, ...legacy } = withoutProject
      const poll = (capabilities: typeof input.capabilities) =>
        post(
          {
            kind: 'poll-dispatches',
            capabilities,
            activeDispatchIds: input.activeDispatchIds.slice(0, 32)
          },
          {
            isHostLevel: true,
            signal: input.signal,
            parse: (payload) => ({
              dispatch: PollDispatchesPayloadSchema.parse(payload ?? { dispatch: null }).dispatch
            })
          }
        )
      if (!supportsTemporaryWorkspace || !temporaryWorkspaceAgents) {
        return poll(legacy)
      }
      if (projectWorkspace && supportsProjectWorkspace) {
        const current = await poll(input.capabilities)
        if (current.kind !== 'unsupported') {
          return current
        }
        supportsProjectWorkspace = false
      }
      const result = await poll(withoutProject)
      if (result.kind !== 'unsupported') {
        return result
      }
      supportsTemporaryWorkspace = false
      return poll(legacy)
    },
    reconcileDispatch(input) {
      return post(
        {
          kind: 'reconcile-dispatch',
          dispatchId: input.dispatchId,
          attemptId: input.attemptId,
          localState: input.localState,
          ...(input.resolvedAgent ? { resolvedAgent: input.resolvedAgent } : {}),
          ...(input.branchName ? { branchName: input.branchName } : {}),
          ...(input.worktreeName ? { worktreeName: input.worktreeName } : {}),
          ...(input.stageLabel ? { stageLabel: input.stageLabel } : {}),
          ...(input.summary ? { summary: input.summary } : {}),
          ...(input.diffStats ? { diffStats: input.diffStats } : {}),
          ...(input.errorMessage ? { errorMessage: input.errorMessage } : {})
        },
        {
          isHostLevel: false,
          dispatchId: input.dispatchId,
          signal: input.signal,
          parse: (payload) => ReconcileDispatchPayloadSchema.parse(payload)
        }
      )
    },
    heartbeatDispatch: (input) =>
      post(
        {
          kind: 'heartbeat-dispatch',
          dispatchId: input.dispatchId,
          attemptId: input.attemptId,
          claimEpoch: input.claimEpoch
        },
        {
          isHostLevel: false,
          dispatchId: input.dispatchId,
          signal: input.signal,
          parse: () => ({ ack: true })
        }
      ),
    reportDispatchProgress: (input) =>
      post(
        {
          kind: 'report-dispatch-progress',
          dispatchId: input.dispatchId,
          attemptId: input.attemptId,
          claimEpoch: input.claimEpoch,
          status: input.status,
          ...(input.resolvedAgent ? { resolvedAgent: input.resolvedAgent } : {}),
          ...(input.branchName ? { branchName: input.branchName } : {}),
          ...(input.worktreeName ? { worktreeName: input.worktreeName } : {}),
          ...(input.stageLabel ? { stageLabel: input.stageLabel } : {})
        },
        {
          isHostLevel: false,
          dispatchId: input.dispatchId,
          signal: input.signal,
          parse: () => ({ ack: true })
        }
      ),
    completeDispatch: (input) =>
      post(
        {
          kind: 'complete-dispatch',
          dispatchId: input.dispatchId,
          attemptId: input.attemptId,
          claimEpoch: input.claimEpoch,
          summary: input.summary,
          ...(input.branchName ? { branchName: input.branchName } : {}),
          ...(input.worktreeName ? { worktreeName: input.worktreeName } : {}),
          ...(input.diffStats ? { diffStats: input.diffStats } : {})
        },
        {
          isHostLevel: false,
          dispatchId: input.dispatchId,
          signal: input.signal,
          parse: () => ({ ack: true })
        }
      ),
    failDispatch: (input) =>
      post(
        {
          kind: 'fail-dispatch',
          dispatchId: input.dispatchId,
          attemptId: input.attemptId,
          claimEpoch: input.claimEpoch,
          errorMessage: input.errorMessage
        },
        {
          isHostLevel: false,
          dispatchId: input.dispatchId,
          signal: input.signal,
          parse: () => ({ ack: true })
        }
      ),
    ackDispatchStop: (input) =>
      post(
        {
          kind: 'ack-dispatch-stop',
          dispatchId: input.dispatchId,
          evidence: input.evidence ?? revocationStopEvidence(input.code)
        },
        {
          isHostLevel: false,
          dispatchId: input.dispatchId,
          signal: input.signal,
          parse: () => ({ ack: true })
        }
      )
  }
}
