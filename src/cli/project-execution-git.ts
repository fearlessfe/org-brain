import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { GitDeliverySchema } from '../main/project-assistant/project-execution-contract-bridge'
import { StatusPorcelainParser } from '../shared/git/status/git-status-porcelain-parser'

export class ExecutionCheckoutError extends Error {}
export async function runExecutionGit(
  cwd: string,
  args: string[],
  error: string,
  env?: NodeJS.ProcessEnv
) {
  const result = await runProcess({
    program: 'git',
    args,
    cwd,
    timeoutMs: 600_000,
    maxOutputBytes: 4096,
    env: { ...process.env, ...env, GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'https:ssh' }
  })
  if (result.code !== 0) {
    throw new ExecutionCheckoutError(error)
  }
  return result.stdout.trim()
}

export function executionHead(cwd: string) {
  return runExecutionGit(cwd, ['rev-parse', '--verify', 'HEAD'], 'Could not read the task commit.')
}

async function deliveryTree(worktree: string, headSha: string, dirty: boolean) {
  const failure = 'Could not save the delivery snapshot.'
  let tree: string
  if (dirty) {
    const temporary = await mkdtemp(join(tmpdir(), 'orca-delivery-'))
    try {
      const index = join(temporary, 'index')
      const env = { GIT_INDEX_FILE: index }
      const original = await runExecutionGit(
        worktree,
        ['rev-parse', '--git-path', 'index'],
        failure
      )
      await copyFile(resolve(worktree, original), index)
      await runExecutionGit(
        worktree,
        ['-c', 'core.splitIndex=false', 'add', '-A', '--', '.'],
        failure,
        env
      )
      tree = await runExecutionGit(worktree, ['write-tree'], failure, env)
    } finally {
      await rm(temporary, { recursive: true, force: true })
    }
  } else {
    tree = await runExecutionGit(worktree, ['rev-parse', '--verify', `${headSha}^{tree}`], failure)
  }
  return tree
}

export async function matchesGitDelivery(delivery: ReturnType<typeof GitDeliverySchema.parse>) {
  if (!delivery.snapshotSha || (await executionHead(delivery.worktreePath)) !== delivery.headSha) {
    return false
  }
  const tree = await deliveryTree(delivery.worktreePath, delivery.headSha, true)
  const expected = await runExecutionGit(
    delivery.worktreePath,
    ['rev-parse', '--verify', `${delivery.snapshotSha}^{tree}`],
    'Previous delivery snapshot unavailable.'
  )
  return tree === expected
}

async function snapshotDelivery(
  worktree: string,
  baseSha: string,
  headSha: string,
  dirty: boolean
) {
  const failure = 'Could not save the delivery snapshot.'
  const tree = await deliveryTree(worktree, headSha, dirty)
  // A single parent lets the existing commit viewer compare the whole delivery against its base.
  const snapshot = await runExecutionGit(
    worktree,
    [
      '-c',
      'user.name=Orca',
      '-c',
      'user.email=orca@localhost',
      'commit-tree',
      tree,
      '-p',
      baseSha,
      '-m',
      'Project delivery snapshot'
    ],
    failure
  )
  await runExecutionGit(
    worktree,
    ['update-ref', `refs/orca/deliveries/${snapshot}`, snapshot],
    failure
  )
  return snapshot
}

export async function readGitDelivery(
  worktreePath: string,
  baseSha: string,
  reviewUrl?: string,
  snapshot = false
) {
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
  const delivery = GitDeliverySchema.parse({
    worktreePath,
    baseSha,
    headSha: parser.branch.head,
    branch: parser.branch.branch?.slice('refs/heads/'.length) ?? null,
    hasUncommittedChanges: parser.statusLength > 0 || Boolean(result.outputTruncated),
    reviewUrl
  })
  if (snapshot) {
    delivery.snapshotSha = await snapshotDelivery(
      worktreePath,
      baseSha,
      delivery.headSha,
      delivery.hasUncommittedChanges
    ).catch(() => null)
  }
  return delivery
}
