import { createHash, randomUUID } from 'node:crypto'
import {
  canonicalCloneKey,
  ProjectIdSchema,
  RequestIdSchema,
  type ProjectAssistantBridge,
  type WorkspaceRepositoryItemInput
} from '@orca-cloud/project-assistant-contract'
import type { LocalSyncBridge } from '../../shared/project-assistant-local-sync'
import type {
  DesktopRepositoriesParams,
  PairedRepositoriesResult
} from '../../shared/remote-runtime/pairing/workspace-repositories-contract'
import { browseProjectDirectories } from './project-folder-link'
import {
  currentBranch,
  hasGitDirectory,
  inspectCheckout,
  localRepos,
  materializeCheckout,
  RepositoryProblem,
  resolveCheckout,
  type RepositoryRuntime
} from './paired-repository-selection'

type Catalog = Pick<
  ProjectAssistantBridge,
  'getSession' | 'listProjectRepositories' | 'updateProjectRepositoryItems'
>
type Sync = Pick<
  LocalSyncBridge,
  'getState' | 'syncProject' | 'bindRepository' | 'unbindRepository'
>

export async function managePairedRepositories(
  { projectId: cloudProjectId, projectName, expectedSubject, action }: DesktopRepositoriesParams,
  runtime: RepositoryRuntime,
  bridge: Catalog,
  sync: Sync,
  client: 'mobile' | 'desktop' = 'mobile'
): Promise<PairedRepositoriesResult> {
  async function verifyAccount() {
    const session = await bridge.getSession({})
    if (
      session.kind !== 'ok' ||
      session.value.kind !== 'signed-in' ||
      session.value.subject !== expectedSubject
    ) {
      throw new RepositoryProblem('account')
    }
  }
  try {
    await verifyAccount()
    if (action.kind === 'local') {
      const repos = localRepos(runtime).toSorted((a, b) =>
        a.displayName.localeCompare(b.displayName)
      )
      return {
        kind: 'choices',
        path: null,
        parent: null,
        git: false,
        more: repos.length > action.offset + 50,
        directories: repos
          .slice(action.offset, action.offset + 50)
          .map((repo) => ({ name: repo.displayName, path: repo.path }))
      }
    }
    if (action.kind === 'browse') {
      const { path, parent, more, directories } = await browseProjectDirectories(action)
      return {
        kind: 'choices',
        path,
        parent,
        more,
        directories,
        git: !!parent && (await hasGitDirectory(path))
      }
    }
    if (action.kind === 'inspect' || action.kind === 'resolve') {
      return {
        kind: 'preview',
        selection:
          action.kind === 'inspect'
            ? await inspectCheckout(runtime, action.path, client)
            : await resolveCheckout(runtime, action.url, client)
      }
    }
    const projectId = ProjectIdSchema.parse(cloudProjectId)
    const catalog = await bridge.listProjectRepositories({ projectId })
    if (catalog.kind !== 'ok') {
      throw new RepositoryProblem('permission')
    }
    const { revision, items } = catalog.value
    if (action.kind === 'list') {
      const state = await sync.getState({ cloudProjectId })
      await verifyAccount()
      const rows = await Promise.all(
        items.map(async (item) => {
          const entry = state.repositories.find(
            (repo) =>
              repo.cloudRepositoryId === item.repositoryId &&
              repo.canonicalCloneKey === item.canonicalCloneKey
          )
          const path = entry?.localPath ?? null
          return {
            repositoryId: item.repositoryId,
            name: item.name,
            url: item.repositoryUrl.startsWith('local-git://') ? null : item.repositoryUrl,
            path,
            ready: entry?.status === 'ready',
            branch: path ? await currentBranch(path) : null
          }
        })
      )
      return { kind: 'list', revision, items: rows }
    }
    if (action.revision !== revision) {
      throw new RepositoryProblem('conflict')
    }
    async function update(next: WorkspaceRepositoryItemInput[]) {
      await verifyAccount()
      const result = await bridge.updateProjectRepositoryItems({
        projectId,
        expectedRevision: revision,
        requestId: RequestIdSchema.parse(randomUUID()),
        items: next
      })
      if (result.kind !== 'ok') {
        throw new RepositoryProblem(
          result.error.code === 'version-conflict' ? 'conflict' : 'permission'
        )
      }
      return result.value.items
    }
    async function reconcile(next: typeof items) {
      await verifyAccount()
      await sync.syncProject({ cloudProjectId, cloudProjectName: projectName, items: next })
    }
    const inputs = items.map(
      ({ repositoryId, repositoryUrl, name, description, defaultBranch, roleHint }) => ({
        repositoryId,
        repositoryUrl,
        name,
        description,
        defaultBranch,
        roleHint
      })
    )
    if (action.kind === 'remove' || action.kind === 'unlink') {
      if (!items.some((item) => item.repositoryId === action.repositoryId)) {
        throw new RepositoryProblem('conflict')
      }
      if (action.kind === 'remove') {
        await reconcile(
          await update(inputs.filter((item) => item.repositoryId !== action.repositoryId))
        )
      } else {
        await verifyAccount()
        await sync.unbindRepository({ cloudProjectId, cloudRepositoryId: action.repositoryId })
      }
      return { kind: 'saved' }
    }
    const repo = await materializeCheckout(runtime, action.selection, client)
    const localKey = createHash('sha256')
      .update(JSON.stringify([projectId, repo.id]))
      .digest('hex')
    const url = action.selection.url ?? `local-git://${localKey}`
    const key = canonicalCloneKey(url)
    const existing = items.find((item) => item.canonicalCloneKey === key)
    const next = existing
      ? items
      : await update([
          ...inputs,
          { repositoryUrl: url, name: repo.displayName.trim().slice(0, 120) }
        ])
    const item = next.find((entry) => entry.canonicalCloneKey === key)
    if (!item) {
      throw new RepositoryProblem('conflict')
    }
    await reconcile(next)
    await verifyAccount()
    const bound = await sync.bindRepository({
      cloudProjectId,
      cloudRepositoryId: item.repositoryId,
      localRepoId: repo.id
    })
    if (
      !bound.repositories.some(
        (entry) =>
          entry.cloudRepositoryId === item.repositoryId &&
          entry.localRepoId === repo.id &&
          entry.status === 'ready'
      )
    ) {
      throw new RepositoryProblem('sync')
    }
    return { kind: 'saved' }
  } catch (error) {
    return { kind: 'error', code: error instanceof RepositoryProblem ? error.code : 'access' }
  }
}
