import { useEffect, useRef, useState } from 'react'
import { FolderGit2, FolderOpen, GitBranch } from 'lucide-react'
import {
  canonicalCloneKey,
  WorkspaceRepositoriesSchema,
  type Project
} from '@orca-cloud/project-assistant-contract'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getNewWorkspaceDialogEligibleRepos } from '../../../../shared/new-workspace/new-workspace-dialog-repo'
import { isRepoHidden } from '../../../../shared/project/catalog/hidden-projects'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { useWorktreesForRepo } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { branchName } from '@/lib/source-control/branches/branch-name'
import { useRepos } from '@/store/repos/use-repository-catalog'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { normalizeRepositoryUrl } from './ExecutionCheckoutFields'
import { matchingClone, repositoryCloneKey } from './repository-clone-identity'
import { WorkChoice } from './PlanWorkFields'
import {
  cloneWorkspaceRepository,
  openRepositoryDirectory,
  repositoryDirectories,
  pickRepositoryDirectory
} from './workspace-repository-directory'

export default function WorkspaceRepositories({
  project,
  subject,
  editable,
  busy,
  store
}: {
  project: Project
  subject: string
  editable: boolean
  busy: boolean
  store: ProjectAssistantStore
}) {
  const t = useTranslate()
  const [url, setUrl] = useState('')
  const repos = useRepos()
  const catalog = getNewWorkspaceDialogEligibleRepos(repos).filter((repo) => !isRepoHidden(repo))
  const urls = project.repositories
  if (!urls) {
    return (
      <p className="text-sm text-muted-foreground">
        {t(
          'projectAssistant.repositoriesUnavailable',
          'Update the workspace service to use shared repositories.'
        )}
      </p>
    )
  }
  const next = [...urls, normalizeRepositoryUrl(url)]
  const valid = WorkspaceRepositoriesSchema.safeParse(next).success
  return (
    <section className="mx-auto w-full max-w-3xl space-y-4 py-3">
      <h2 className="text-base font-semibold">
        {t('projectAssistant.sharedRepositories', 'Workspace repositories')}
      </h2>
      {urls.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {t('projectAssistant.noRepositories', 'No repositories linked to this workspace.')}
        </p>
      )}
      <ul className="divide-y divide-border">
        {urls.map((repositoryUrl) => (
          <RepositoryDirectory
            key={repositoryUrl}
            url={repositoryUrl}
            catalog={catalog}
            storageKey={JSON.stringify([
              'workspace-repository',
              subject,
              project.id,
              canonicalCloneKey(repositoryUrl)
            ])}
            busy={busy}
            remove={
              editable
                ? () =>
                    store.updateProject(project, {
                      kind: 'repositories',
                      repositories: urls.filter((item) => item !== repositoryUrl)
                    })
                : undefined
            }
          />
        ))}
      </ul>
      {editable && (
        <form
          className="space-y-2"
          onSubmit={async (event) => {
            event.preventDefault()
            if (
              valid &&
              !busy &&
              (await store.updateProject(project, { kind: 'repositories', repositories: next }))
            ) {
              setUrl('')
            }
          }}
        >
          <Label htmlFor="workspace-repository-url">
            {t('projectAssistant.checkoutRepository', 'Repository URL')}
          </Label>
          <div className="flex items-center gap-2">
            <Input
              id="workspace-repository-url"
              value={url}
              maxLength={2048}
              onChange={(event) => setUrl(event.target.value)}
              aria-invalid={Boolean(url && !valid)}
            />
            <Button type="submit" size="sm" disabled={!valid || busy}>
              {t('projectAssistant.addRepository', 'Add repository')}
            </Button>
          </div>
          {url && !valid && (
            <p role="alert" className="text-xs text-destructive">
              {t(
                'projectAssistant.repositoryUrlInvalid',
                'Enter a unique HTTPS or Git SSH repository URL without credentials (up to 100 repositories).'
              )}
            </p>
          )}
        </form>
      )}
    </section>
  )
}

function RepositoryDirectory({
  url,
  catalog,
  storageKey,
  busy,
  remove
}: {
  url: string
  catalog: Repo[]
  storageKey: string
  busy: boolean
  remove?: () => Promise<boolean>
}) {
  const t = useTranslate()
  const [binding, setBinding] = useState(() => localStorage.getItem(storageKey))
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [choosing, setChoosing] = useState(false)
  const alive = useRef(false)
  useEffect(() => {
    alive.current = true
    const sync = (event: StorageEvent) => {
      if (!event.key || event.key === storageKey) {
        setBinding(localStorage.getItem(storageKey))
      }
    }
    window.addEventListener('storage', sync)
    return () => {
      alive.current = false
      window.removeEventListener('storage', sync)
    }
  }, [storageKey])
  const matches = catalog.filter(
    (repo) => getRepoExecutionHostId(repo) === 'local' && matchingClone(repo, url)
  )
  const selected = binding
    ? catalog.find((repo) => repositoryCloneKey(repo) === binding)
    : matches.length === 1
      ? matches[0]
      : undefined
  function bind(repo: Repo) {
    const key = repositoryCloneKey(repo)
    localStorage.setItem(storageKey, key)
    setBinding(key)
    setChoosing(false)
    setError('')
  }
  async function perform(action: () => Promise<void>) {
    if (pending) {
      return
    }
    setPending(true)
    setError('')
    try {
      await action()
    } catch (cause) {
      if (alive.current) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    }
    if (alive.current) {
      setPending(false)
    }
  }
  const ambiguous = !binding && matches.length > 1
  return (
    <li className="space-y-2 py-3">
      <div className="flex items-start gap-2">
        <FolderGit2 className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0">
          <p className="break-all text-sm font-medium">
            {new URL(url).pathname
              .replace(/\/+$/, '')
              .split('/')
              .pop()
              ?.replace(/\.git$/, '') || canonicalCloneKey(url)}
          </p>
          <p className="select-all break-all font-mono text-xs text-muted-foreground">{url}</p>
        </div>
      </div>
      {selected ? (
        <RepositoryLocation repo={selected} />
      ) : binding ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t(
            'projectAssistant.directoryUnavailable',
            'The working directory is unavailable. Reconnect its host or link another folder.'
          )}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={pending || Boolean(binding && !selected)}
          onClick={() =>
            void perform(async () => {
              if (ambiguous) {
                setChoosing(true)
                return
              }
              const repo = selected ?? (await cloneWorkspaceRepository(url))
              if (!alive.current) {
                return
              }
              bind(repo)
              await openRepositoryDirectory(repo, () => alive.current)
            })
          }
        >
          {pending
            ? t('projectAssistant.preparingDirectory', 'Preparing directory…')
            : selected
              ? t('projectAssistant.openDirectory', 'Open directory')
              : ambiguous
                ? t('projectAssistant.chooseClone', 'Choose a clone')
                : t('projectAssistant.cloneAndOpen', 'Clone and open')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={pending}
          aria-expanded={choosing}
          onClick={() => setChoosing(!choosing)}
        >
          {t('projectAssistant.linkDirectory', 'Link existing directory')}
        </Button>
        {remove && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || pending}
            onClick={() => void remove()}
          >
            {t('projectAssistant.unlinkRepository', 'Remove from workspace')}
          </Button>
        )}
      </div>
      {choosing && (
        <div className="space-y-2 rounded-md border border-border p-3">
          {catalog.length > 0 && (
            <WorkChoice
              title={t('projectAssistant.knownDirectories', 'Directories in Orca')}
              value={selected ? repositoryCloneKey(selected) : ''}
              options={catalog.map((repo) => ({
                value: repositoryCloneKey(repo),
                label: [repo.displayName, getRepoExecutionHostId(repo), repo.path].join(' · ')
              }))}
              disabled={pending}
              change={(key) => {
                const repo = catalog.find((item) => repositoryCloneKey(item) === key)
                if (repo) {
                  void perform(async () => bind(repo))
                }
              }}
            />
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() =>
              void perform(async () => {
                const repo = await pickRepositoryDirectory()
                if (repo && alive.current) {
                  bind(repo)
                }
              })
            }
          >
            {t('projectAssistant.browseDirectory', 'Browse this computer…')}
          </Button>
          {binding && (
            <Button
              variant="ghost"
              size="sm"
              disabled={pending}
              onClick={() => {
                localStorage.removeItem(storageKey)
                setBinding(null)
                setChoosing(false)
              }}
            >
              {t('projectAssistant.resetDirectory', 'Use automatic location')}
            </Button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="break-words text-sm text-destructive">
          {error}
        </p>
      )}
    </li>
  )
}

function RepositoryLocation({ repo }: { repo: Repo }) {
  const repos = useRepos()
  const trees = useWorktreesForRepo(repo.id)
  const directories = repositoryDirectories(repo, repos, trees)
  return (
    <div className="space-y-1 font-mono text-xs">
      <p className="flex items-start gap-2 break-all">
        <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
        {repo.path}
      </p>
      {repo.kind !== 'folder' &&
        directories.map((tree) => (
          <p
            key={tree.id}
            className="flex flex-wrap items-center gap-2 break-all text-muted-foreground"
          >
            <GitBranch className="size-3.5 shrink-0" />
            <span>{branchName(tree.branch) || tree.head.slice(0, 8)}</span>
            {tree.path !== repo.path && <span>{tree.path}</span>}
          </p>
        ))}
    </div>
  )
}
