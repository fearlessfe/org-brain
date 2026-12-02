import { canonicalCloneKey } from '../main/project-assistant/project-execution-contract-bridge'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { prepareExecutionTask } from './project-execution-agent'
import { executionHead, executionWorktree, readGitDelivery } from './project-execution-worktree'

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

    const baseSha = await executionHead(worktree)
    for (let index = 0; index < 80; index += 1) {
      await writeFile(
        join(worktree, `untracked-${String(index).padStart(3, '0')}-${'x'.repeat(60)}.txt`),
        '1\n'
      )
    }
    const delivery = await readGitDelivery(worktree, baseSha, undefined, true)
    expect(delivery).toMatchObject({
      worktreePath: worktree,
      baseSha,
      headSha: baseSha,
      hasUncommittedChanges: true
    })
    await writeFile(join(worktree, 'README.md'), 'unfinished revision\n')
    expect(git(['show', `${delivery.snapshotSha}:README.md`]).toString()).toBe('edge\n')
    expect(
      git(['show', `${delivery.snapshotSha}:untracked-000-${'x'.repeat(60)}.txt`]).toString()
    ).toBe('1\n')
    expect(
      git(['rev-parse', `${delivery.snapshotSha}^`])
        .toString()
        .trim()
    ).toBe(baseSha)
    expect(await executionHead(worktree)).toBe(baseSha)
    expect(git(['-C', worktree, 'diff', '--cached', '--name-only']).toString()).toBe('')
    const resumed = await executionWorktree(subdir, { branch: 'release/edge' }, checkouts, {
      kind: 'worktree',
      delivery
    })
    expect(resumed).toBe(worktree)
    expect(await readFile(join(resumed, 'README.md'), 'utf8')).toBe('unfinished revision\n')
    expect(await readFile(join(resumed, `untracked-000-${'x'.repeat(60)}.txt`), 'utf8')).toBe('1\n')
    const restored = await executionWorktree(subdir, {}, checkouts, {
      kind: 'commit',
      sha: baseSha
    })
    expect(restored).not.toBe(worktree)
    expect(await readFile(join(restored, 'README.md'), 'utf8')).toBe('edge\n')
    await expect(
      executionWorktree(subdir, {}, checkouts, {
        kind: 'worktree',
        delivery: { ...delivery, branch: 'other' }
      })
    ).rejects.toThrow('previous task worktree')
    expect(delivery.branch).toMatch(/^orca\/task-/)

    expect(canonicalCloneKey('https://git.example:8443/team/repo.git')).not.toBe(
      canonicalCloneKey('https://git.example:9443/team/repo.git')
    )
    expect(canonicalCloneKey('ssh://git@GitHub.com:22/Team/Repo.git')).toBe(
      canonicalCloneKey('https://github.com/team/repo/')
    )
    expect(canonicalCloneKey('git@gitlab.example.test:group/sub/project.git')).toBe(
      canonicalCloneKey('https://gitlab.example.test/group/sub/project')
    )
    expect(canonicalCloneKey('https://git.example/Team/App.git')).not.toBe(
      canonicalCloneKey('https://git.example/team/app.git')
    )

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
