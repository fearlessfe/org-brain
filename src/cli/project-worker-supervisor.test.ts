import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { runKimiTask } from './project-execution-kimi'
import { superviseProjectJob } from './project-worker-supervisor'

vi.mock('./project-execution-agent', () => ({
  prepareExecutionTask: async (_connection: unknown, cwd: string) => ({
    prompt: 'Approved task',
    cwd
  })
}))
vi.mock('./project-execution-kimi', () => ({ runKimiTask: vi.fn() }))

it('runs a dispatch once across concurrent listeners and reuses its receipt after a restart', async () => {
  const journal = await mkdtemp(join(tmpdir(), 'orca-worker-test-'))
  try {
    const input = {
      job: { agent: 'kimi' as const, runId: randomUUID(), contextToken: 'a'.repeat(64) },
      endpoint: 'http://localhost/v1/project-assistant/execution-context/mcp',
      cwd: journal,
      journal
    }
    const report = { artifact: 'Report', evidence: 'Verified all criteria' }
    vi.mocked(runKimiTask).mockImplementation(async (_cwd, _connection, _prompt, callbacks) => {
      callbacks?.onText(JSON.stringify(report))
    })
    await Promise.all([superviseProjectJob(input), superviseProjectJob(input)])
    await superviseProjectJob(input)

    expect(runKimiTask).toHaveBeenCalledTimes(1)
    expect(JSON.parse(await readFile(join(journal, 'result.json'), 'utf8'))).toEqual({
      kind: 'complete',
      ...report
    })
  } finally {
    await rm(journal, { recursive: true, force: true })
  }
})
