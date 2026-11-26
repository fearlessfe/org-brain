import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { getDefaultUserDataPath } from './runtime/profile/metadata'

type Checkout = { repositoryUrl?: string; branch?: string }
export class ExecutionCheckoutError extends Error {}

function remoteUrl(value: string) {
  if (/[\s\\\p{Cc}]/u.test(value)) {
    return
  }
  try {
    const url = new URL(value.replace(/^git@([\w.-]+):(.+)$/, 'ssh://git@$1/$2'))
    if (
      !(
        (url.protocol === 'https:' && !url.username) ||
        (url.protocol === 'ssh:' && url.username === 'git')
      ) ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname.length < 2 ||
      url.hostname.startsWith('-')
    ) {
      return
    }
    return url.href.replace(/\/$/, '')
  } catch {
    return undefined
  }
}

async function git(cwd: string, args: string[], error: string) {
  const result = await runProcess({
    program: 'git',
    args,
    cwd,
    timeoutMs: 600_000,
    maxOutputBytes: 4096,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'https:ssh' }
  })
  if (result.code !== 0) {
    throw new ExecutionCheckoutError(error)
  }
  return result.stdout.trim()
}

async function repositoryCache(root: string, url: string) {
  const parent = join(root, 'repositories')
  const cache = join(parent, createHash('sha256').update(url).digest('hex'))
  if ((await stat(cache).catch(() => null))?.isDirectory()) {
    return cache
  }
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const temporary = await mkdtemp(join(parent, '.init-'))
  try {
    await git(temporary, ['init', '--bare'], 'Could not initialize the Git repository cache.')
    await git(temporary, ['remote', 'add', 'origin', url], 'Could not configure the Git remote.')
    try {
      await rename(temporary, cache)
    } catch (error) {
      if (!(await stat(cache).catch(() => null))?.isDirectory()) {
        throw error
      }
    }
    return cache
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}

function canonicalCloneKey(url: string) {
  return url.replace(/\/$/, '').replace(/\.git$/i, '')
}

export async function executionWorktree(
  cwd: string,
  checkout?: Checkout,
  root = join(getDefaultUserDataPath(), 'project-checkouts')
) {
  const pairedRoot = await git(
    cwd,
    ['rev-parse', '--show-toplevel'],
    'Not a Git repository.'
  ).catch(() => '')
  if (!pairedRoot && !checkout?.repositoryUrl && !checkout?.branch) {
    return cwd
  }
  const url = checkout?.repositoryUrl && remoteUrl(checkout.repositoryUrl)
  if (checkout?.repositoryUrl !== undefined && !url) {
    throw new ExecutionCheckoutError('Use a credential-free HTTPS or Git SSH clone URL.')
  }
  if (!url && !pairedRoot) {
    throw new ExecutionCheckoutError(
      'Specify a repository in this conversation or pair a Git checkout.'
    )
  }
  const branch = checkout?.branch
  if (branch !== undefined) {
    const invalid = 'Invalid Git base branch.'
    if (!branch || branch.startsWith('-') || branch.length > 255 || branch.includes('\0')) {
      throw new ExecutionCheckoutError(invalid)
    }
    await git(cwd, ['check-ref-format', `refs/heads/${branch}`], invalid)
  }
  const origin = pairedRoot
    ? await git(
        pairedRoot,
        ['config', '--get', 'remote.origin.url'],
        'No origin configured.'
      ).catch(() => '')
    : ''
  const normalizedOrigin = origin ? remoteUrl(origin) : undefined
  const repo =
    url && (!normalizedOrigin || canonicalCloneKey(normalizedOrigin) !== canonicalCloneKey(url))
      ? await repositoryCache(root, url)
      : pairedRoot
  const id = randomUUID()
  const path = join(root, 'worktrees', id)
  let base = branch ? `refs/heads/${branch}` : 'HEAD'
  const localBase =
    !url && branch && origin
      ? await git(
          repo,
          ['show-ref', '--verify', '--hash', base],
          'Branch is not available locally.'
        ).catch(() => '')
      : ''
  if (url || (branch && origin && !localBase)) {
    const source = base
    base = `refs/orca/execution/${id}`
    await git(
      repo,
      [
        'fetch',
        '--no-tags',
        '--no-recurse-submodules',
        '--no-write-fetch-head',
        '--refmap=',
        'origin',
        `${source}:${base}`
      ],
      'Could not fetch the Git base. Check the repository, branch and Git credentials on the execution host.'
    )
  }
  try {
    await git(repo, ['worktree', 'prune'], 'Could not prune stale Git worktrees.').catch(() => {})
    await mkdir(join(root, 'worktrees'), { recursive: true, mode: 0o700 })
    await git(
      repo,
      ['worktree', 'add', '-b', `orca/task-${id}`, path, base],
      'Could not create the task worktree from the selected Git base.'
    )
    return path
  } finally {
    if (base.startsWith('refs/orca/execution/')) {
      await git(
        repo,
        ['update-ref', '-d', base],
        'Could not release the temporary Git reference.'
      ).catch(() => {})
    }
  }
}
