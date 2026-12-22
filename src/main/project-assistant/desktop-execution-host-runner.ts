import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { access, link, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { uptime } from 'node:os'
import path from 'node:path'
import { spawnProcess } from '@orca/process-host'
import {
  forceTerminateProcessTree,
  posixProcessGroupQuiet
} from '@orca/process-host/process-tree-termination'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { terminateDesktopChildTree } from './desktop-execution-host-process'
import {
  markDesktopRunProcessJournalStopped,
  posixGroupExists,
  writeDesktopRunProcessJournal
} from './desktop-execution-host-process-journal'
import {
  optionalVerification,
  VerificationAgentSchema,
  ExecutionAgentSchema,
  GitDeliverySchema,
  ReworkStartSchema,
  type GitDelivery,
  type ReworkStart
} from './project-execution-contract-bridge'

// Cloud permits reassignment after 30s without an observation heartbeat.
const OBSERVATION_LEASE_MS = 30_000

export const ExecutionHostJobSchema = lazyZodSchema(() =>
  z.union([
    z.object({
      runId: z.string().uuid(),
      agent: z.enum(ExecutionAgentSchema.options),
      verifier: z.enum(VerificationAgentSchema.options).optional(),
      start: z
        .custom<ReworkStart>((value) => ReworkStartSchema.safeParse(value).success)
        .optional(),
      supportsGitDelivery: z.literal(true).optional(),
      supportsDeliverySnapshot: z.literal(true).optional(),
      contextToken: z.string().regex(/^[a-f0-9]{64}$/),
      room: z.undefined().optional()
    }),
    z.object({
      runId: z.string().uuid(),
      contextToken: z.string().regex(/^[a-f0-9]{64}$/),
      room: z.literal(true),
      roomProtocol: z.literal(2)
    })
  ])
)
export type ExecutionHostJob = z.infer<typeof ExecutionHostJobSchema>

export const ExecutionHostPollResponseSchema = lazyZodSchema(() =>
  z.object({
    job: ExecutionHostJobSchema.nullable()
  })
)

export const ExecutionHostReceiptSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('room-result'), answer: z.string().min(1).max(48000) }),
    z
      .object({
        kind: z.literal('complete'),
        artifact: z.string().trim().min(1).max(4000),
        evidence: z.string().trim().min(1).max(4000),
        verification: optionalVerification(),
        gitDelivery: z
          .custom<GitDelivery>((value) => GitDeliverySchema.safeParse(value).success)
          .optional()
      })
      .strict(),
    z.object({ kind: z.literal('fail'), evidence: z.string().min(1).max(4000) })
  ])
)
export type ExecutionHostReceipt = z.infer<typeof ExecutionHostReceiptSchema>

const StartedJournalSchema = lazyZodSchema(() =>
  z.object({ pid: z.number().int().positive().optional() })
)

function isFsError(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
}

export async function ensureJournalDirectory(dirPath: string): Promise<void> {
  await mkdir(dirPath, { mode: 0o700, recursive: true })
}

export async function readJournal<T>(filePath: string, schema: z.ZodType<T>): Promise<T | null> {
  try {
    return schema.parse(JSON.parse(await readFile(filePath, 'utf8')))
  } catch (error) {
    if (isFsError(error, 'ENOENT')) {
      return null
    }
    throw error
  }
}

export async function writeJournal(
  filePath: string,
  value: unknown,
  replace: boolean
): Promise<boolean> {
  const temp = `${filePath}.${randomUUID()}`
  try {
    await writeFile(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
    await (replace ? rename(temp, filePath) : link(temp, filePath))
    return true
  } catch (error) {
    if (!replace && isFsError(error, 'EEXIST')) {
      return false
    }
    throw error
  } finally {
    await rm(temp, { force: true })
  }
}

export async function journalTime(filePath: string): Promise<number | null> {
  try {
    return (await stat(filePath)).mtimeMs
  } catch (error) {
    if (isFsError(error, 'ENOENT')) {
      return null
    }
    throw error
  }
}

export async function supervisorExited(directory: string): Promise<boolean> {
  const startedPath = path.join(directory, 'started.json')
  const started = await readJournal(startedPath, StartedJournalSchema)
  const recordedAt = await journalTime(startedPath)
  if (recordedAt !== null && recordedAt < Date.now() - uptime() * 1000 - 2_000) {
    return true
  }
  if (started?.pid) {
    try {
      process.kill(started.pid, 0)
      return false
    } catch (error) {
      return isFsError(error, 'ESRCH')
    }
  }
  return false
}

let cachedSupervisorPath: string | null = null

async function pathAccessible(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath)
    return true
  } catch {
    return false
  }
}

export async function resolveSupervisorScriptPath(): Promise<string> {
  if (cachedSupervisorPath) {
    return cachedSupervisorPath
  }
  const baseDir = typeof __dirname === 'string' ? __dirname : import.meta.dirname
  const candidates = [
    path.resolve(baseDir, '..', 'cli', 'project-worker-supervisor.js'),
    path.resolve(baseDir, '..', '..', 'cli', 'project-worker-supervisor.js'),
    path.resolve(baseDir, '..', '..', '..', 'out', 'cli', 'project-worker-supervisor.js'),
    path.resolve(baseDir, 'project-worker-supervisor.js')
  ]
  const probed = await Promise.all(
    candidates.map(async (candidate) => {
      const unpacked = candidate.replace(/\.asar([/\\])/, '.asar.unpacked$1')
      const [unpackedOk, candidateOk] = await Promise.all([
        unpacked !== candidate ? pathAccessible(unpacked) : Promise.resolve(false),
        pathAccessible(candidate)
      ])
      return unpackedOk ? unpacked : candidateOk ? candidate : null
    })
  )
  const resolved = probed.find((entry) => entry !== null) ?? candidates[0]!
  cachedSupervisorPath = resolved
  return resolved
}

const STOP_GRACE_MS = 2_000

export type ActiveDesktopWorkerRun = {
  id: string
  renew(): void
  /** `graceful` sends SIGTERM and escalates after a grace period (Windows always force-kills). */
  stop(stopReason?: string, options?: { graceful?: boolean }): Promise<void>
  check(): Promise<void>
  hasExited(): boolean
  isTreeStopped(): boolean
}

export async function startDesktopWorkerRun(input: {
  cwd: string
  journal: string
  job: ExecutionHostJob
  hostEndpoint: string
  hostId?: string
  supervisorPath?: string
}): Promise<ActiveDesktopWorkerRun> {
  const supervisorPath = input.supervisorPath ?? (await resolveSupervisorScriptPath())
  const endpoint = new URL(input.hostEndpoint)
  endpoint.pathname = endpoint.pathname.replace(
    /execution-host$/,
    input.job.room ? 'room-cli/mcp' : 'execution-context/mcp'
  )
  const hostId = input.hostId ?? (path.basename(path.dirname(input.journal)) || 'desktop-host')
  const child = spawnProcess({
    program: process.execPath,
    args: [supervisorPath, '--managed'],
    cwd: input.cwd,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['pipe', 'ignore', 'ignore', 'ipc'],
    detached: true
  })
  const journalWritten = child.pid
    ? writeDesktopRunProcessJournal(input.journal, {
        runId: input.job.runId,
        hostId,
        pid: child.pid
      }).catch(() => {})
    : Promise.resolve()
  let treeStopped = !child.pid
  let terminated: Promise<boolean> | undefined
  const terminate = () => (terminated ??= forceTerminateProcessTree(child))
  const terminateGracefully = () => (terminated ??= terminateDesktopChildTree(child, STOP_GRACE_MS))
  let reason = 'The execution supervisor stopped before recording a delivery.'
  let expired: ReturnType<typeof setTimeout> | undefined
  const expiredLease = () => {
    reason = 'The execution host lost contact with the task service and stopped the agent.'
    void terminate().catch(() => false)
  }
  const renew = () => {
    clearTimeout(expired)
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      expired = setTimeout(expiredLease, OBSERVATION_LEASE_MS)
      expired.unref?.()
    }
  }
  renew()
  let groupNeedsVerification = false
  const exited = once(child, 'exit')
    .catch(() => undefined)
    .then(async () => {
      clearTimeout(expired)
      // Detached process group can briefly outlive its leader while CLI descendants exit.
      if (process.platform !== 'win32' && child.pid && !(await posixProcessGroupQuiet(child.pid))) {
        groupNeedsVerification = !(await terminate())
      }
      if (!groupNeedsVerification) {
        treeStopped = true
        await journalWritten
        await markDesktopRunProcessJournalStopped(input.journal)
      }
      await writeJournal(
        path.join(input.journal, 'result.json'),
        { kind: 'fail', evidence: reason },
        false
      )
    })
  void exited.catch(() => {})

  async function confirmExit(): Promise<void> {
    await exited
    if (!treeStopped && process.platform !== 'win32' && child.pid) {
      if (!(await posixProcessGroupQuiet(child.pid))) {
        throw new Error('The previous execution process group is still active.')
      }
    }
    groupNeedsVerification = false
    if (!treeStopped) {
      treeStopped = true
      await journalWritten
      await markDesktopRunProcessJournalStopped(input.journal)
    }
  }

  child.stdin?.on('error', () => {})
  child.stdin?.end(
    JSON.stringify({
      job: input.job,
      journal: input.journal,
      cwd: input.cwd,
      endpoint: endpoint.href
    })
  )

  const hasExited = () => child.exitCode !== null || child.signalCode !== null || !child.pid
  return {
    id: input.job.runId,
    renew,
    hasExited,
    isTreeStopped: () => treeStopped,
    async stop(stopReason?: string, options?: { graceful?: boolean }) {
      if (stopReason) {
        reason = stopReason
      }
      const needsTermination =
        !treeStopped &&
        child.pid !== undefined &&
        (!hasExited() || (process.platform !== 'win32' && posixGroupExists(child.pid)))
      if (needsTermination && !(await (options?.graceful ? terminateGracefully() : terminate()))) {
        throw new Error('Could not stop the previous execution process tree.')
      }
      await confirmExit()
    },
    async check() {
      if (hasExited()) {
        await confirmExit()
      }
    }
  }
}
