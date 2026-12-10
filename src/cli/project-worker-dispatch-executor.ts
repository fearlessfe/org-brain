import type { ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import {
  childProcessHasExited,
  processGroupExists
} from '@orca/process-host/process-tree-termination'
import type {
  LocalDispatchNativeExecutor,
  StartNativeLocalDispatchInput
} from '../shared/project-assistant-host/local-dispatch-executor-types'
import {
  buildSpawnErrorRecord,
  prepareCliDispatchWorkspace,
  stopCliDispatchesByDispatchId,
  sweepPendingCliCleanups,
  waitUntilCliGroupQuiet
} from './project-worker-dispatch-lifecycle'
import {
  buildInitialCliDispatchRecord,
  buildSettledCliDispatchRecord,
  CliDispatchRecordSchema,
  cleanupEphemeralArtifacts,
  defaultRunGit,
  defaultSpawnCliAgent,
  isCliProcessGroupAlive,
  terminateOrphanCliPid,
  toCliDispatchSnapshot,
  writeCliDispatchRecordSync,
  type CliDispatchAgentProcess,
  type CliDispatchRecord,
  type CliRunGit
} from './project-worker-dispatch-process'
import { journalDirectory, readJournal, writeJournal } from './project-worker-journal'
import { DEFAULT_TERMINATION_GRACE_MS, terminateChildProcessTree } from './project-worker-process'

export type CliDispatchExecutorOptions = {
  root: string
  contextMcpEndpoint?: string | null
  terminationGraceMs?: number
  groupQuietGraceMs?: number
  runGit?: CliRunGit
  spawnAgent?: (input: {
    agent: StartNativeLocalDispatchInput['agent']
    executionPolicy: StartNativeLocalDispatchInput['executionPolicy']
    worktreePath: string
    taskPrompt: string
    outputFile: string
    mcpConfigFile?: string | null
    contextMcpEndpoint?: string | null
    contextToken?: string | null
    hooksTrusted: boolean
  }) => CliDispatchAgentProcess
}

export function createCliLocalDispatchExecutor(
  options: CliDispatchExecutorOptions
): LocalDispatchNativeExecutor {
  const runGit = options.runGit ?? defaultRunGit
  const spawnAgent = options.spawnAgent ?? defaultSpawnCliAgent
  const graceMs = options.terminationGraceMs ?? DEFAULT_TERMINATION_GRACE_MS
  const dispatchesDir = join(options.root, 'v2-dispatches')
  const worktreesDir = join(options.root, 'v2-worktrees')
  const liveProcesses = new Map<string, CliDispatchAgentProcess>()
  const settlingIds = new Set<string>()
  const listeners = new Set<() => void>()

  const notify = () => {
    for (const listener of listeners) {
      listener()
    }
  }
  const keyToId = (externalDispatchKey: string) =>
    createHash('sha256').update(externalDispatchKey).digest('hex').slice(0, 32)
  const recordPath = (nativeDispatchId: string) => join(dispatchesDir, `${nativeDispatchId}.json`)

  async function saveRecord(record: CliDispatchRecord): Promise<void> {
    await journalDirectory(dispatchesDir)
    await writeJournal(recordPath(record.nativeDispatchId), record, true)
  }

  async function settleRecord(
    record: CliDispatchRecord,
    exitCode: number | null,
    signalCode: string | null,
    fromRecovery: boolean
  ): Promise<CliDispatchRecord> {
    const settled = await buildSettledCliDispatchRecord({
      runGit,
      record,
      exitCode,
      signalCode,
      fromRecovery
    })
    await saveRecord(settled)
    return settled
  }

  async function refreshRecord(record: CliDispatchRecord): Promise<CliDispatchRecord> {
    if (record.phase === 'completed' || record.phase === 'failed' || record.phase === 'stopped') {
      if (record.cleanupPending && (await cleanupEphemeralArtifacts(runGit, record))) {
        const next = { ...record, cleanupPending: false }
        await saveRecord(next)
        return next
      }
      return record
    }
    if (settlingIds.has(record.nativeDispatchId)) {
      return record
    }
    const live = liveProcesses.get(record.nativeDispatchId)
    const leaderAlive = Boolean(live && live.exitCode === null && live.signalCode === null)
    const groupAlive = record.pid !== null && isCliProcessGroupAlive(record.pid)
    if (leaderAlive || groupAlive) {
      return record
    }
    return settleRecord(record, record.exitCode, record.signalCode, true)
  }

  async function stopSingleRecord(existing: CliDispatchRecord, reason: string): Promise<boolean> {
    const live = liveProcesses.get(existing.nativeDispatchId)
    let stopped = true
    if (live) {
      const needsStop =
        live.pid !== undefined &&
        (!childProcessHasExited(live) ||
          (process.platform !== 'win32' && processGroupExists(live.pid)))
      if (needsStop) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the spawner returns a real ChildProcess; CliDispatchAgentProcess only narrows its type for stubs.
        stopped = await terminateChildProcessTree(live as ChildProcess, graceMs)
      }
      if (stopped) {
        liveProcesses.delete(existing.nativeDispatchId)
      }
    } else if (existing.pid !== null && isCliProcessGroupAlive(existing.pid)) {
      stopped = await terminateOrphanCliPid(
        { pid: existing.pid, startedAt: existing.startedAt },
        graceMs
      )
    }
    if (!stopped) {
      return false
    }
    const cleaned = await cleanupEphemeralArtifacts(runGit, existing)
    await saveRecord({
      ...existing,
      phase: 'stopped',
      stageLabel: 'Stopped',
      errorMessage: reason,
      cleanupPending: !cleaned
    })
    notify()
    return true
  }

  return {
    isAvailable: () => true,
    async lookupByExternalKey(externalDispatchKey) {
      const existing = await readJournal(
        recordPath(keyToId(externalDispatchKey)),
        CliDispatchRecordSchema
      )
      return existing ? toCliDispatchSnapshot(await refreshRecord(existing)) : null
    },
    async observeDispatch(nativeDispatchId) {
      const existing = await readJournal(recordPath(nativeDispatchId), CliDispatchRecordSchema)
      return existing ? toCliDispatchSnapshot(await refreshRecord(existing)) : null
    },
    async startDispatch(startInput) {
      const nativeDispatchId = keyToId(startInput.externalDispatchKey)
      const existing = await readJournal(recordPath(nativeDispatchId), CliDispatchRecordSchema)
      if (existing) {
        return toCliDispatchSnapshot(await refreshRecord(existing))
      }
      if (
        startInput.executionPolicy === 'read-only' &&
        startInput.agent !== 'claude' &&
        startInput.agent !== 'codex'
      ) {
        throw new Error(
          `Read-only execution policy refuses unsupported agent "${startInput.agent}" on headless CLI host (fail-closed).`
        )
      }

      const { worktreePath, outputFile, mcpConfigFile, baseHeadSha } =
        await prepareCliDispatchWorkspace({
          runGit,
          dispatchesDir,
          worktreesDir,
          nativeDispatchId,
          startInput,
          contextMcpEndpoint: options.contextMcpEndpoint
        })

      const initial = buildInitialCliDispatchRecord({
        startInput,
        nativeDispatchId,
        worktreePath,
        baseHeadSha,
        outputFile,
        mcpConfigFile
      })
      writeCliDispatchRecordSync(recordPath(nativeDispatchId), initial)

      let child: CliDispatchAgentProcess
      try {
        child = spawnAgent({
          agent: startInput.agent,
          executionPolicy: startInput.executionPolicy,
          worktreePath,
          taskPrompt: startInput.taskPrompt,
          outputFile,
          mcpConfigFile,
          hooksTrusted: startInput.hooksTrusted,
          contextMcpEndpoint: options.contextMcpEndpoint,
          contextToken: startInput.contextToken
        })
      } catch (error) {
        await cleanupEphemeralArtifacts(runGit, initial)
        throw error
      }

      // Identity stamps when the pid first exists; a slow pre-spawn write must not skew the start age.
      const running: CliDispatchRecord = {
        ...initial,
        pid: child.pid ?? null,
        startedAt: new Date().toISOString(),
        phase: 'running',
        stageLabel: startInput.action === 'inspect' ? 'Inspecting (read-only)' : 'Running locally'
      }
      liveProcesses.set(nativeDispatchId, child)
      writeCliDispatchRecordSync(recordPath(nativeDispatchId), running)

      let settlementStarted = false
      const settleAfterGroupQuiet = async (
        code: number | null,
        signal: NodeJS.Signals | null,
        spawnErrorMessage?: string
      ) => {
        if (settlementStarted) {
          return
        }
        settlementStarted = true
        settlingIds.add(nativeDispatchId)
        liveProcesses.delete(nativeDispatchId)
        try {
          await child.outputFlushed?.catch(() => {})
          const recPath = recordPath(nativeDispatchId)
          let latest = await readJournal(recPath, CliDispatchRecordSchema)
          if (!latest || latest.phase === 'stopped') {
            return
          }
          if (latest.exitCode !== code || latest.signalCode !== signal) {
            latest = { ...latest, exitCode: code, signalCode: signal }
            await saveRecord(latest)
          }
          const quiet = await waitUntilCliGroupQuiet(recPath, latest, {
            quietGraceMs: options.groupQuietGraceMs,
            terminateGraceMs: graceMs
          })
          if (!quiet) {
            return
          }
          await (spawnErrorMessage
            ? buildSpawnErrorRecord(runGit, quiet, spawnErrorMessage).then(saveRecord)
            : settleRecord(quiet, code, signal, false))
          notify()
        } finally {
          settlingIds.delete(nativeDispatchId)
        }
      }

      child.on('exit', (code, signal) => {
        void settleAfterGroupQuiet(code, signal).catch(() => {})
      })
      child.on('error', (error) => {
        void settleAfterGroupQuiet(
          null,
          null,
          `Failed to spawn headless CLI agent: ${error.message}`
        ).catch(() => {})
      })

      return toCliDispatchSnapshot(running)
    },
    async stopDispatch(nativeDispatchId, reason) {
      const existing = await readJournal(recordPath(nativeDispatchId), CliDispatchRecordSchema)
      return existing ? stopSingleRecord(existing, reason) : true
    },
    async stopByDispatchId(dispatchId, reason) {
      return stopCliDispatchesByDispatchId({
        dispatchesDir,
        dispatchId,
        reason,
        stopSingle: stopSingleRecord
      })
    },
    sweepPendingCleanups: () => sweepPendingCliCleanups({ dispatchesDir, runGit, saveRecord }),
    subscribeChanges(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
}
