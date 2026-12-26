import { lstat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { canonicalCloneKey, GitRepositorySchema } from '@orca-cloud/project-assistant-contract'
import { getRepoExecutionHostId } from '../../shared/execution-host/execution-host'
import { isRepoHidden } from '../../shared/project/catalog/hidden-projects'
import type {
  PairedRepoPreview,
  PairedRepositoriesResult
} from '../../shared/remote-runtime/pairing/workspace-repositories-contract'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { runTaskFolderGit } from '../runtime/workspaces/task-folder/task-folder-git'
import { validateMobileDirectory } from './project-folder-link'

export type RepositoryRuntime = Pick<
  OrcaRuntimeService,
  | 'listVisibleRepos'
  | 'addRepo'
  | 'cloneRepo'
  | 'checkCloneTarget'
  | 'getDefaultCreateProjectParent'
>
export class RepositoryProblem extends Error {
  constructor(readonly code: Extract<PairedRepositoriesResult, { kind: 'error' }>['code']) {
    super(code)
  }
}

export function localRepos(runtime: RepositoryRuntime) {
  return runtime
    .listVisibleRepos()
    .filter(
      (repo) =>
        repo.kind !== 'folder' && !isRepoHidden(repo) && getRepoExecutionHostId(repo) === 'local'
    )
}

export function cleanRepositoryUrl(raw: string) {
  const url = raw.trim().replace(/^git@([\w.-]+):(.+)$/, 'ssh://git@$1/$2')
  if (!GitRepositorySchema.shape.repositoryUrl.safeParse(url).success) {
    throw new RepositoryProblem('invalid-url')
  }
  return url
}

export async function hasGitDirectory(path: string) {
  const git = await lstat(join(path, '.git')).catch(() => null)
  return Boolean(git?.isDirectory() || git?.isFile())
}

export async function currentBranch(path: string) {
  return await runTaskFolderGit(path, ['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(
    () => null
  )
}

async function origin(path: string) {
  const raw = await runTaskFolderGit(path, [
    'config',
    '--local',
    '--get',
    'remote.origin.url'
  ]).catch(() => null)
  return raw ? cleanRepositoryUrl(raw) : null
}

export async function inspectCheckout(
  runtime: RepositoryRuntime,
  path: string,
  client: 'mobile' | 'desktop' = 'mobile'
): Promise<PairedRepoPreview> {
  if (!isAbsolute(path)) {
    throw new RepositoryProblem('not-git')
  }
  if (client === 'mobile' && !localRepos(runtime).some((repo) => repo.path === path)) {
    await validateMobileDirectory(path)
  }
  if (!(await hasGitDirectory(path))) {
    throw new RepositoryProblem('not-git')
  }
  const root = await runTaskFolderGit(path, ['rev-parse', '--show-toplevel']).catch(() => null)
  if (!root || relative(root, path) !== '') {
    throw new RepositoryProblem('not-git')
  }
  return { path, url: await origin(path), branch: await currentBranch(path), clone: false }
}

export async function resolveCheckout(
  runtime: RepositoryRuntime,
  raw: string,
  client: 'mobile' | 'desktop' = 'mobile'
): Promise<PairedRepoPreview> {
  const url = cleanRepositoryUrl(raw)
  const destination = runtime.getDefaultCreateProjectParent()
  const target = await runtime.checkCloneTarget({ url, destination })
  const key = canonicalCloneKey(url)
  const paths = new Set(localRepos(runtime).map((repo) => repo.path))
  const standard = join(destination, target.folderName)
  if (await hasGitDirectory(standard)) {
    paths.add(standard)
  }
  const matches: string[] = []
  const candidates = [...paths]
  for (let index = 0; index < candidates.length; index += 4) {
    await Promise.all(
      candidates.slice(index, index + 4).map(async (path) => {
        if (!(await hasGitDirectory(path))) {
          return
        }
        const remote = await origin(path).catch(() => null)
        if (remote && canonicalCloneKey(remote) === key) {
          matches.push(path)
        }
      })
    )
    if (matches.length > 1) {
      throw new RepositoryProblem('ambiguous')
    }
  }
  if (matches[0]) {
    return inspectCheckout(runtime, matches[0], client)
  }
  const name = target.status === 'free' ? target.folderName : target.suggestedFolderName
  if (!name) {
    throw new RepositoryProblem('access')
  }
  return { path: join(destination, name), url, clone: true, branch: null }
}

export async function materializeCheckout(
  runtime: RepositoryRuntime,
  selection: PairedRepoPreview,
  client: 'mobile' | 'desktop' = 'mobile'
) {
  if (selection.clone && !selection.url) {
    throw new RepositoryProblem('invalid-url')
  }
  const actual =
    selection.clone && selection.url
      ? await resolveCheckout(runtime, selection.url, client)
      : await inspectCheckout(runtime, selection.path, client)
  if (
    actual.path !== selection.path ||
    actual.url !== selection.url ||
    actual.clone !== selection.clone
  ) {
    throw new RepositoryProblem('conflict')
  }
  const repo =
    actual.clone && actual.url
      ? await runtime
          .cloneRepo(actual.url, dirname(actual.path), undefined, basename(actual.path))
          .catch(() => {
            throw new RepositoryProblem('clone')
          })
      : await runtime.addRepo(actual.path, 'git')
  if (
    repo.kind === 'folder' ||
    getRepoExecutionHostId(repo) !== 'local' ||
    relative(repo.path, actual.path) !== ''
  ) {
    throw new RepositoryProblem('not-git')
  }
  const url = await origin(repo.path)
  if (
    url !== actual.url &&
    (!url || !actual.url || canonicalCloneKey(url) !== canonicalCloneKey(actual.url))
  ) {
    throw new RepositoryProblem('conflict')
  }
  return repo
}
