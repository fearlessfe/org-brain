import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildReceivedLedgerEntry,
  createLocalDispatchLedgerStore,
  type LocalDispatchLedgerEntry
} from './local-dispatch-ledger'

function buildLedgerEntry(dispatchId: string): LocalDispatchLedgerEntry {
  return buildReceivedLedgerEntry({
    claimed: {
      dispatchId,
      attemptId: '99999999-9999-4999-8999-999999999999',
      attemptNumber: 1,
      claimEpoch: 0,
      action: 'inspect',
      executionPolicy: 'read-only',
      agent: 'codex',
      repositoryId: '33333333-3333-4333-8333-333333333333',
      taskTitle: 'Inspect auth',
      taskPrompt: 'Inspect the auth flow.',
      gitDelivery: 'local-worktree-only',
      resultVisibility: 'requester-only'
    },
    projectId: '22222222-2222-4222-8222-222222222222',
    hostId: '11111111-1111-4111-8111-111111111111',
    externalDispatchKey: `project-assistant:${dispatchId}:99999999`,
    worktreeName: `pa-${dispatchId.slice(0, 8)}`,
    branchName: null,
    updatedAt: '2026-01-01T00:00:00.000Z'
  })
}

describe('local dispatch ledger store', () => {
  const cleanups: (() => Promise<void>)[] = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.()
    }
  })

  it('salvages valid entries from a corrupt ledger and quarantines the original bytes before overwriting', async () => {
    const base = await mkdtemp(join(tmpdir(), 'orca-ledger-'))
    cleanups.push(() => rm(base, { recursive: true, force: true }))
    const ledgerPath = join(base, 'local-dispatch-ledger.json')
    const valid = buildLedgerEntry('44444444-5555-4666-8777-888888888888')
    // A newer build writing an extra field trips .strict(); it must not bury the valid entry.
    const poisoned = {
      ...buildLedgerEntry('44444444-5555-4666-8777-888888888889'),
      futureField: true
    }
    await writeFile(ledgerPath, JSON.stringify({ version: 1, entries: [poisoned, valid] }), 'utf8')

    const store = createLocalDispatchLedgerStore(ledgerPath)
    expect((await store.readAll()).map((entry) => entry.dispatchId)).toEqual([valid.dispatchId])

    await store.upsert(buildLedgerEntry('44444444-5555-4666-8777-888888888887'))

    const quarantineNames = (await readdir(base)).filter((name) =>
      name.startsWith('local-dispatch-ledger.json.corrupt-')
    )
    expect(quarantineNames).toHaveLength(1)
    const quarantined: { entries: { dispatchId: string; futureField?: unknown }[] } = JSON.parse(
      await readFile(join(base, quarantineNames[0]!), 'utf8')
    )
    expect(quarantined.entries.map((entry) => entry.dispatchId)).toEqual([
      poisoned.dispatchId,
      valid.dispatchId
    ])
    expect(quarantined.entries[0]?.futureField).toBe(true)
    expect((await store.readAll()).map((entry) => entry.dispatchId)).toEqual([
      valid.dispatchId,
      '44444444-5555-4666-8777-888888888887'
    ])
  })
})
