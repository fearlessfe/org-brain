import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { prepareExecutionTask } from './project-execution-agent'
import { executionWorktree } from './project-execution-worktree'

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
    const { prompt } = await prepareExecutionTask(
      { endpoint: 'https://example.test/mcp', token: 'fixture' },
      tmpdir()
    )
    expect(prompt).toContain('report-v1.md')
    expect(prompt).toContain('Missing the sample input.')
    expect(prompt).not.toContain('x'.repeat(241))
  } finally {
    vi.unstubAllGlobals()
  }
})

it('creates an isolated task worktree from a paired subdirectory branch and rejects unsafe URLs', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'orca-exec-wt-'))
  const repo = join(sandbox, 'repo')
  const subdir = join(repo, 'packages', 'app')
  const checkouts = join(sandbox, 'checkouts')
  try {
    await mkdir(subdir, { recursive: true })
    const git = (args: string[]) =>
      execFileSync('git', args, {
        cwd: repo,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.test',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.test'
        }
      })
    git(['init', '-b', 'main'])
    await writeFile(join(repo, 'README.md'), 'main\n')
    git(['add', 'README.md'])
    git(['commit', '-m', 'init'])
    git(['checkout', '-b', 'release/edge'])
    await writeFile(join(repo, 'README.md'), 'edge\n')
    git(['commit', '-am', 'edge'])
    git(['checkout', 'main'])

    const worktree = await executionWorktree(subdir, { branch: 'release/edge' }, checkouts)
    expect(await readFile(join(worktree, 'README.md'), 'utf8')).toBe('edge\n')

    await expect(
      executionWorktree(
        subdir,
        { repositoryUrl: 'https://user:secret@example.test/team/repo.git' },
        checkouts
      )
    ).rejects.toThrow('credential-free')
    await expect(
      executionWorktree(subdir, { branch: '--upload-pack=evil' }, checkouts)
    ).rejects.toThrow('Invalid Git base branch.')
  } finally {
    await rm(sandbox, { recursive: true, force: true })
  }
})
