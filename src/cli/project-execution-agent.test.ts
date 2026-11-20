import { expect, it, vi } from 'vitest'
import { taskPrompt } from './project-execution-agent'

it('includes the returned artifact and failed checks in a bounded retry prompt', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json({
      result: {
        content: [
          {
            text: JSON.stringify({
              title: 'Correct a report',
              version: 2,
              contextVersion: 1,
              criteria: ['Include samples'],
              plan: { text: 'Write a verified report' },
              entries: [],
              rework: {
                submission: 4,
                artifact: 'report-v1.md',
                failedChecks: [
                  {
                    criterion: 'Include samples',
                    note: `Missing the sample input. ${'x'.repeat(3000)}`
                  }
                ]
              }
            })
          }
        ]
      }
    })
  )
  try {
    const prompt = await taskPrompt({ endpoint: 'https://example.test/mcp', token: 'fixture' })
    expect(prompt).toContain('report-v1.md')
    expect(prompt).toContain('Missing the sample input.')
    expect(prompt).not.toContain('x'.repeat(241))
  } finally {
    vi.unstubAllGlobals()
  }
})
