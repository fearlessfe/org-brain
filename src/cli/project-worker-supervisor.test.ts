import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { runProjectAcpTask } from './project-execution-acp'
import { parseDeliveryReport, superviseProjectJob } from './project-worker-supervisor'

vi.mock('./project-execution-agent', () => ({
  prepareExecutionTask: async (_connection: unknown, cwd: string) => ({
    prompt: 'Approved task',
    cwd
  })
}))
vi.mock('./project-execution-acp', () => ({ runProjectAcpTask: vi.fn() }))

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
    vi.mocked(runProjectAcpTask).mockImplementation(
      async (_cwd, _connection, _prompt, callbacks) => {
        callbacks?.onText(JSON.stringify(report))
      }
    )
    await Promise.all([superviseProjectJob(input), superviseProjectJob(input)])
    await superviseProjectJob(input)

    expect(runProjectAcpTask).toHaveBeenCalledTimes(1)
    expect(JSON.parse(await readFile(join(journal, 'result.json'), 'utf8'))).toEqual({
      kind: 'complete',
      ...report
    })
  } finally {
    await rm(journal, { recursive: true, force: true })
  }
})

it('reads only the final report after streamed progress, including braces and multilingual text', () => {
  const artifact = '步骤 {"file": "文档"}'
  expect(
    parseDeliveryReport(
      `准备中\n{"artifact":"partial"}\n\`\`\`json\n${JSON.stringify({
        evidence: '已验证',
        artifact,
        reviewUrl: null
      })}\n\`\`\``
    )
  ).toEqual({ artifact, evidence: '已验证', reviewUrl: null })
  expect(() =>
    parseDeliveryReport('{"artifact":"old","evidence":"superseded"}\nFinal report missing')
  ).toThrow()
})
