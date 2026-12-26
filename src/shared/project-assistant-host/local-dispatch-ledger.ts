import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  LocalDispatchClaimSchema,
  validDispatchWorkspace,
  type LocalDispatchClaim
} from './local-dispatch-protocol-types'

export const LocalDispatchLedgerStateSchema = lazyZodSchema(() =>
  z.enum([
    'received',
    'materializing',
    'worker-starting',
    'running',
    'awaiting-approval',
    'awaiting-input',
    'completed',
    'failed',
    'cancelled',
    'revoked'
  ])
)

export type LocalDispatchLedgerState = z.infer<typeof LocalDispatchLedgerStateSchema>

export const LocalDispatchDiffStatsLedgerSchema = lazyZodSchema(() =>
  z
    .object({
      filesChanged: z.number().int().nonnegative(),
      insertions: z.number().int().nonnegative(),
      deletions: z.number().int().nonnegative()
    })
    .strict()
)

export type LocalDispatchDiffStatsLedger = z.infer<typeof LocalDispatchDiffStatsLedgerSchema>

export const LocalDispatchLedgerEntrySchema = lazyZodSchema(() =>
  LocalDispatchClaimSchema.extend({
    projectId: z.string().uuid(),
    hostId: z.string().uuid(),
    externalDispatchKey: z.string().min(1),
    worktreeName: z.string().min(1),
    branchName: z.string().nullable(),
    localState: LocalDispatchLedgerStateSchema,
    nativeDispatchId: z.string().nullable(),
    taskId: z.string().nullable(),
    runId: z.string().nullable(),
    worktreeId: z.string().nullable(),
    sessionId: z.string().nullable(),
    stageLabel: z.string().nullable(),
    summaryText: z.string().nullable(),
    diffStats: LocalDispatchDiffStatsLedgerSchema.nullable(),
    errorMessage: z.string().nullable(),
    revocationCode: z.string().nullable(),
    cloudSettled: z.boolean(),
    stopAcked: z.boolean(),
    updatedAt: z.string()
  })
    .strict()
    .refine(validDispatchWorkspace)
)

export type LocalDispatchLedgerEntry = z.infer<typeof LocalDispatchLedgerEntrySchema>

const LedgerFileSchema = lazyZodSchema(() =>
  z
    .object({
      version: z.literal(1),
      entries: z.array(LocalDispatchLedgerEntrySchema)
    })
    .strict()
)

const MAX_RETAINED_SETTLED_ENTRIES = 200

export type LocalDispatchTargetResolution = {
  dispatchId: string
  worktreeId: string
  sessionId: string | null
  branchName: string | null
  worktreeName: string
  action: 'inspect' | 'modify'
}

export type LocalDispatchLedgerStore = {
  readAll(): Promise<LocalDispatchLedgerEntry[]>
  get(dispatchId: string): Promise<LocalDispatchLedgerEntry | null>
  upsert(entry: LocalDispatchLedgerEntry): Promise<LocalDispatchLedgerEntry>
  patch(
    dispatchId: string,
    updater: (current: LocalDispatchLedgerEntry) => LocalDispatchLedgerEntry
  ): Promise<LocalDispatchLedgerEntry | null>
  resolveTarget(dispatchId: string): Promise<LocalDispatchTargetResolution | null>
}

export function isTerminalLedgerState(state: LocalDispatchLedgerState): boolean {
  return state === 'completed' || state === 'failed' || state === 'cancelled' || state === 'revoked'
}

export function buildReceivedLedgerEntry(input: {
  claimed: LocalDispatchClaim
  projectId: string
  hostId: string
  externalDispatchKey: string
  worktreeName: string
  branchName: string | null
  updatedAt: string
}): LocalDispatchLedgerEntry {
  return {
    // Strip lease details and the per-attempt context token before persisting.
    ...LocalDispatchClaimSchema.parse(input.claimed),
    projectId: input.projectId,
    hostId: input.hostId,
    externalDispatchKey: input.externalDispatchKey,
    worktreeName: input.worktreeName,
    branchName: input.branchName,
    localState: 'received',
    nativeDispatchId: null,
    taskId: null,
    runId: null,
    worktreeId: null,
    sessionId: null,
    stageLabel: 'Claimed on host',
    summaryText: null,
    diffStats: null,
    errorMessage: null,
    revocationCode: null,
    cloudSettled: false,
    stopAcked: false,
    updatedAt: input.updatedAt
  }
}

const isEnoent = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'

export function createLocalDispatchLedgerStore(filePath: string): LocalDispatchLedgerStore {
  let cache: Map<string, LocalDispatchLedgerEntry> | null = null
  let writeQueue: Promise<void> = Promise.resolve()

  // Original bytes must survive any flush: move unloadable ledgers aside before reuse.
  async function quarantineUnreadableLedger(reason: string): Promise<void> {
    const quarantinePath = `${filePath}.corrupt-${Date.now()}`
    try {
      await rename(filePath, quarantinePath)
    } catch (moveError) {
      if (!isEnoent(moveError)) {
        console.error('[local-dispatch-ledger] quarantine failed for', filePath, moveError)
        throw moveError
      }
      return
    }
    console.error(
      `[local-dispatch-ledger] quarantined unreadable ledger ${filePath} -> ${quarantinePath} (${reason})`
    )
  }

  async function ensureLoaded(): Promise<Map<string, LocalDispatchLedgerEntry>> {
    if (cache) {
      return cache
    }
    let value: unknown
    try {
      value = JSON.parse(await readFile(filePath, 'utf8'))
    } catch (error) {
      if (!isEnoent(error)) {
        await quarantineUnreadableLedger(String(error))
      }
      cache = new Map()
      return cache
    }
    const parsed = LedgerFileSchema.safeParse(value)
    if (parsed.success) {
      cache = new Map()
      for (const item of parsed.data.entries) {
        cache.set(item.dispatchId, item)
      }
      return cache
    }
    // One unknown entry (e.g. a field a newer build added) must not wipe valid ones.
    const rawEntries =
      value !== null && typeof value === 'object' && 'entries' in value ? value.entries : []
    const entries = Array.isArray(rawEntries) ? rawEntries : []
    cache = new Map()
    let invalidCount = 0
    for (const item of entries) {
      const single = LocalDispatchLedgerEntrySchema.safeParse(item)
      invalidCount += single.success ? 0 : 1
      if (single.success) {
        cache.set(single.data.dispatchId, single.data)
      }
    }
    await quarantineUnreadableLedger(
      invalidCount > 0 ? `${invalidCount} invalid entries` : 'ledger schema mismatch'
    )
    return cache
  }

  function pruneSettled(map: Map<string, LocalDispatchLedgerEntry>): void {
    const settled = [...map.values()]
      .filter((entry) => isTerminalLedgerState(entry.localState) && entry.cloudSettled)
      .sort((a, b) => (a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : 0))
    while (settled.length > MAX_RETAINED_SETTLED_ENTRIES) {
      const oldest = settled.shift()
      if (oldest) {
        map.delete(oldest.dispatchId)
      }
    }
  }

  async function flushToDisk(map: Map<string, LocalDispatchLedgerEntry>): Promise<void> {
    pruneSettled(map)
    const dir = path.dirname(filePath)
    await mkdir(dir, { recursive: true })
    const tmpPath = `${filePath}.${randomUUID()}.tmp`
    const payload = JSON.stringify({ version: 1, entries: [...map.values()] }, null, 2)
    try {
      await writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 })
      await rename(tmpPath, filePath)
    } catch (error) {
      await rm(tmpPath, { force: true }).catch(() => {})
      throw error
    }
  }

  function enqueueMutation<T>(fn: (map: Map<string, LocalDispatchLedgerEntry>) => T): Promise<T> {
    const run = writeQueue.then(async () => {
      const map = await ensureLoaded()
      const result = fn(map)
      await flushToDisk(map)
      return result
    })
    writeQueue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  return {
    async readAll() {
      await writeQueue
      const map = await ensureLoaded()
      return [...map.values()]
    },
    async get(dispatchId) {
      await writeQueue
      const map = await ensureLoaded()
      return map.get(dispatchId) ?? null
    },
    async upsert(entry) {
      const validated = LocalDispatchLedgerEntrySchema.parse(entry)
      return await enqueueMutation((map) => {
        map.set(validated.dispatchId, validated)
        return validated
      })
    },
    async patch(dispatchId, updater) {
      return await enqueueMutation((map) => {
        const current = map.get(dispatchId)
        if (!current) {
          return null
        }
        const next = LocalDispatchLedgerEntrySchema.parse(updater(current))
        map.set(dispatchId, next)
        return next
      })
    },
    async resolveTarget(dispatchId) {
      await writeQueue
      const map = await ensureLoaded()
      const entry = map.get(dispatchId)
      if (!entry || !entry.worktreeId) {
        return null
      }
      return {
        dispatchId: entry.dispatchId,
        worktreeId: entry.worktreeId,
        sessionId: entry.sessionId,
        branchName: entry.branchName,
        worktreeName: entry.worktreeName,
        action: entry.action
      }
    }
  }
}
