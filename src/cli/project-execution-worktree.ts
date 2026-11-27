import {
  GitDeliverySchema,
  type GitDelivery,
  type ExecutionCheckout
} from '@orca-cloud/project-assistant-contract'
import { isNoWriteFetchHeadUnsupportedError } from '../shared/git/fetch/git-fetch-head-capability'
import { StatusPorcelainParser } from '../shared/git/status/git-status-porcelain-parser'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rename, rm, stat } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { getDefaultUserDataPath } from './runtime/profile/metadata'

export type ExecutionStart =
  | { kind: 'worktree'; delivery: GitDelivery }
  | { kind: 'commit'; sha: string }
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

export function executionHead(cwd: string) {
  return git(cwd, ['rev-parse', '--verify', 'HEAD'], 'Could not read the task commit.')
}

export async function readGitDelivery(worktreePath: string, baseSha: string, reviewUrl?: string) {
  const result = await runProcess({
    program: 'git',
    args: ['status', '--porcelain=v2', '--branch', '--untracked-files=normal'],
    cwd: worktreePath,
    timeoutMs: 600_000,
    maxOutputBytes: 65_536,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'https:ssh' }
  })
  if (result.code !== 0) {
    throw new ExecutionCheckoutError('Could not read the task worktree.')
  }
  const parser = new StatusPorcelainParser()
  parser.update(result.stdout, 1)
  if (!result.outputTruncated) {
    parser.finish()
  }
  return GitDeliverySchema.parse({
    worktreePath,
    baseSha,
    headSha: parser.branch.head,
    branch: parser.branch.branch?.slice('refs/heads/'.length) ?? null,
    hasUncommittedChanges: parser.statusLength > 0 || Boolean(result.outputTruncated),
    reviewUrl
  })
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

export function canonicalCloneKey(url: string) {
  const parsed = new URL(url.replace(/^git@([\w.-]+):(.+)$/, 'ssh://git@$1/$2'))
  const pathname = parsed.pathname
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .toLowerCase()
  return `${parsed.hostname.toLowerCase()}${pathname}`
}

export async function executionWorktree(
  cwd: string,
  checkout?: ExecutionCheckout,
  root = join(getDefaultUserDataPath(), 'project-checkouts'),
  start?: ExecutionStart
) {
  const pairedRoot = await git(
    cwd,
    ['rev-parse', '--show-toplevel'],
    'Not a Git repository.'
  ).catch(() => '')
  if (!start && !pairedRoot && !checkout?.repositoryUrl && !checkout?.branch) {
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
  if (!start && branch !== undefined) {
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
  if (start?.kind === 'worktree') {
    const { worktreePath, branch } = start.delivery
    const error =
      'The previous task worktree is missing or has changed. Restore its delivered commit or start from the base branch.'
    const directory = join(root, 'worktrees', basename(worktreePath))
    if (!branch || directory !== worktreePath || !/^[a-f0-9-]{36}$/.test(basename(directory))) {
      throw new ExecutionCheckoutError(error)
    }
    try {
      const commonDirectory = async (path: string) =>
        realpath(resolve(path, await git(path, ['rev-parse', '--git-common-dir'], error)))
      if (
        (await realpath(directory)) !==
          join(await realpath(join(root, 'worktrees')), basename(directory)) ||
        (await realpath(await git(directory, ['rev-parse', '--show-toplevel'], error))) !==
          (await realpath(directory)) ||
        (await commonDirectory(directory)) !== (await commonDirectory(repo)) ||
        (await git(directory, ['symbolic-ref', 'HEAD'], error)) !== `refs/heads/${branch}`
      ) {
        throw new ExecutionCheckoutError(error)
      }
    } catch {
      throw new ExecutionCheckoutError(error)
    }
    return directory
  }
  const id = randomUUID()
  const path = join(root, 'worktrees', id)
  let base = branch ? `refs/heads/${branch}` : 'HEAD'
  const localBase =
    !start && !url && branch && origin
      ? await git(
          repo,
          ['show-ref', '--verify', '--hash', base],
          'Branch is not available locally.'
        ).catch(() => '')
      : ''
  if (start?.kind === 'commit') {
    const message =
      'The delivered commit is unavailable in this repository. Choose the original host or start from the base branch.'
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(start.sha)) {
      throw new ExecutionCheckoutError(message)
    }
    base = start.sha
    if (
      !(await git(repo, ['rev-parse', '--verify', `${base}^{commit}`], message).catch(() => ''))
    ) {
      await git(
        repo,
        ['fetch', '--no-tags', '--no-recurse-submodules', '--refmap=', 'origin', base],
        message
      )
    }
  } else if (url || (branch && origin && !localBase)) {
    const source = base
    base = `refs/orca/execution/${id}`
    const fetchArgs = [
      '--no-tags',
      '--no-recurse-submodules',
      '--refmap=',
      'origin',
      `${source}:${base}`
    ]
    const fetchError =
      'Could not fetch the Git base. Check the repository, branch and Git credentials on the execution host.'
    const fetched = await runProcess({
      program: 'git',
      args: ['fetch', '--no-write-fetch-head', ...fetchArgs],
      cwd: repo,
      timeoutMs: 600_000,
      maxOutputBytes: 4096,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'https:ssh' }
    })
    if (fetched.code !== 0) {
      if (isNoWriteFetchHeadUnsupportedError(fetched)) {
        await git(repo, ['fetch', ...fetchArgs], fetchError)
      } else {
        throw new ExecutionCheckoutError(fetchError)
      }
    }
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
