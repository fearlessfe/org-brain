import path from 'node:path'
import { desktopFolderScope } from './project-folder'
import { createCliLocalDispatchExecutor } from '../../cli/project-worker-dispatch-executor'
import {
  createLocalDispatchHostController,
  createLocalDispatchLedgerStore,
  createLocalDispatchProtocolClient,
  type LocalDispatchNativeExecutor
} from '../../shared/project-assistant-host'
import type { LocalDispatchResolvedTarget } from '../../shared/project-assistant-local-sync'
import {
  revokeHostEntryState,
  revokeRunsOnHostEntry,
  revokedHostResult
} from './desktop-execution-host-jobs'
import type {
  ActiveHostEntry,
  DesktopControlCallResult,
  ProbedExecutionTools
} from './desktop-execution-host-protocol'
import { revokedRunCodes } from './desktop-execution-host-revocation'
import type {
  DesktopExecutionHostCredentialStore,
  StoredHostCredential
} from './desktop-execution-host-store'
import type { PublicSession } from './client-protocol'
import type { ReadyWorkspaceRepository } from './workspace-local-project-sync'

export async function runDesktopV2DispatchStep(input: {
  entry: ActiveHostEntry
  credential: StoredHostCredential
  dispatchesDirectory: string | undefined
  localDispatchExecutor: LocalDispatchNativeExecutor | undefined
  tools: ProbedExecutionTools
  readyRepos: readonly ReadyWorkspaceRepository[]
  onWake: () => void
  onRevokeHost: (res: {
    code: string
    message: string
    explicitRevocation: boolean
  }) => Promise<DesktopControlCallResult>
}): Promise<{ revoked: DesktopControlCallResult | null; activeCount: number }> {
  if (
    !input.localDispatchExecutor?.isAvailable() ||
    !input.dispatchesDirectory ||
    input.entry.revoked
  ) {
    input.entry.liveDispatchCount = 0
    return { revoked: null, activeCount: 0 }
  }
  if (!input.entry.localDispatchController) {
    const ledgerPath = path.join(input.dispatchesDirectory, input.credential.hostId, 'ledger.json')
    input.entry.localDispatchController = createLocalDispatchHostController({
      projectId: input.credential.projectId,
      hostId: input.credential.hostId,
      hostKind: 'desktop',
      projectFolderScope: desktopFolderScope(input.credential),
      ledger: createLocalDispatchLedgerStore(ledgerPath),
      protocol: createLocalDispatchProtocolClient(() => input.entry.credential),
      executor: input.localDispatchExecutor,
      temporaryExecutor: createCliLocalDispatchExecutor({
        root: path.join(input.dispatchesDirectory, input.credential.hostId)
      }),
      onWake: input.onWake
    })
  }
  const res = await input.entry.localDispatchController.runCycle({
    agents: input.tools.agents,
    readyRepositories: input.readyRepos.map((repo) => ({
      cloudRepositoryId: repo.cloudRepositoryId,
      localRepoId: repo.localRepoId ?? null,
      localPath: repo.localPath,
      hooksTrusted: Boolean(repo.hooksTrusted)
    })),
    signal: input.entry.controller.signal
  })
  if (res.kind === 'host-revoked') {
    input.entry.liveDispatchCount = 0
    return { revoked: await input.onRevokeHost(res), activeCount: 0 }
  }
  const activeCount = res.kind === 'aborted' ? 0 : res.activeCount
  input.entry.liveDispatchCount = activeCount
  return { revoked: null, activeCount }
}

export { revokeHostEntryState }

export async function reconcilePolledActiveRun(
  entry: ActiveHostEntry,
  effectiveJobRunId: string | undefined
): Promise<void> {
  if (entry.activeRun && entry.activeRun.id !== effectiveJobRunId) {
    const previous = entry.activeRun
    await previous.stop('Run superseded or retired by project service.')
    if (entry.activeRun === previous) {
      entry.activeRun = null
    }
  } else if (entry.activeRun) {
    await entry.activeRun.check()
    if (entry.activeRun.isTreeStopped() && entry.activeRun.id !== effectiveJobRunId) {
      entry.activeRun = null
    }
  }
}

export async function readDesktopLedgerTarget(input: {
  disposed: boolean
  session: PublicSession
  cloudProjectId: string
  dispatchId: string
  activeEntry: ActiveHostEntry | undefined
  credentials: DesktopExecutionHostCredentialStore
  dispatchesDirectory: string
  localDispatchExecutor: LocalDispatchNativeExecutor | undefined
}): Promise<LocalDispatchResolvedTarget | null> {
  if (input.disposed || input.session.kind !== 'signed-in') {
    return null
  }
  const hostId =
    input.activeEntry?.hostId ??
    (await input.credentials.read(input.session.subject, input.cloudProjectId))?.hostId ??
    null
  if (!hostId) {
    return null
  }
  const ledgerPath = path.join(input.dispatchesDirectory, hostId, 'ledger.json')
  const ledger = createLocalDispatchLedgerStore(ledgerPath)
  const target = await ledger.resolveTarget(input.dispatchId)
  if (!target || target.sessionId || !input.localDispatchExecutor) {
    return target
  }
  const entry = await ledger.get(input.dispatchId)
  if (!entry?.nativeDispatchId) {
    return target
  }
  const snapshot = await input.localDispatchExecutor.observeDispatch(
    entry.nativeDispatchId,
    entry.action
  )
  return { ...target, ptyId: snapshot?.ptyId ?? null }
}

export function createEntryStopTracker(stopEntry: (entry: ActiveHostEntry) => Promise<boolean>): {
  stopProjectEntry(projectId: string, entry: ActiveHostEntry): Promise<boolean>
  awaitProjectStopped(projectId: string): Promise<boolean>
} {
  const pendingStops = new Map<string, Promise<boolean>>()
  const unstoppedEntries = new Map<string, ActiveHostEntry>()

  function stopProjectEntry(projectId: string, entry: ActiveHostEntry): Promise<boolean> {
    const currentStop = stopEntry(entry)
    const prior = pendingStops.get(projectId)
    const tracked = (prior ? prior.then(() => currentStop) : currentStop)
      .then((stopped) => {
        if (!stopped) {
          unstoppedEntries.set(projectId, entry)
        } else if (unstoppedEntries.get(projectId) === entry) {
          unstoppedEntries.delete(projectId)
        }
        return stopped
      })
      .finally(() => {
        if (pendingStops.get(projectId) === tracked) {
          pendingStops.delete(projectId)
        }
      })
    pendingStops.set(projectId, tracked)
    return tracked
  }

  async function awaitProjectStopped(projectId: string): Promise<boolean> {
    const pending = pendingStops.get(projectId)
    if (pending && !(await pending)) {
      return false
    }
    const unstopped = unstoppedEntries.get(projectId)
    return unstopped ? await stopProjectEntry(projectId, unstopped) : true
  }

  return { stopProjectEntry, awaitProjectStopped }
}

export async function finalizeOkRevocations(
  ctx: Omit<
    Parameters<typeof revokeRunsOnHostEntry>[0],
    'runIds' | 'code' | 'runCodes' | 'message' | 'verifyHost'
  >,
  revokedIds: readonly string[],
  payload: unknown
): Promise<DesktopControlCallResult | null> {
  if (revokedIds.length === 0) {
    return null
  }
  await revokeRunsOnHostEntry({
    ...ctx,
    runIds: revokedIds,
    code: 'run-revoked',
    runCodes: revokedRunCodes(payload),
    message: 'Execution run revoked before completion.',
    verifyHost: false
  })
  return ctx.entry.revoked ? revokedHostResult(ctx.entry) : null
}
