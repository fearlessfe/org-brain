import { useState } from 'react'
import { FolderGit2, FolderOpen } from 'lucide-react'
import {
  canonicalCloneKey,
  deriveRepositoryName,
  WorkspaceRepositoriesSchema,
  type Project
} from '@orca-cloud/project-assistant-contract'
import type { Repo } from '../../../../shared/repository/repo-types'
import type {
  CloudRepositoryBindingState,
  LocalSyncBridge,
  ProjectLocalSyncState
} from '../../../../shared/project-assistant-local-sync'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { normalizeRepositoryUrl } from './ExecutionCheckoutFields'
import { useRepositoryRowActions } from './use-repository-row-actions'
import { RepositoryLocation } from './WorkspaceRepositoriesHeader'
import { RepositoryDirectoryChooser } from './WorkspaceRepositoryControls'

function safeCanonicalCloneKey(url: string): string {
  try {
    return canonicalCloneKey(url)
  } catch {
    return url
  }
}

export function LegacyRepositoriesSection({
  project,
  bindingByCloneKey,
  catalog,
  localCatalog,
  localSync,
  editable,
  busy,
  store,
  onSyncStateUpdated
}: {
  project: Project
  bindingByCloneKey: ReadonlyMap<string, CloudRepositoryBindingState>
  catalog: readonly Repo[]
  localCatalog: readonly Repo[]
  localSync: LocalSyncBridge | null
  editable: boolean
  busy: boolean
  store: ProjectAssistantStore
  onSyncStateUpdated: (state: ProjectLocalSyncState) => void
}) {
  const t = useTranslate()
  const [url, setUrl] = useState('')
  const urls = project.repositories ?? []
  const nextUrls = [...urls, normalizeRepositoryUrl(url)]
  const valid = url.trim().length > 0 && WorkspaceRepositoriesSchema.safeParse(nextUrls).success

  return (
    <>
      <p
        role="status"
        className="rounded-md border border-border px-3 py-2 text-xs text-muted-foreground"
      >
        {t(
          'projectAssistant.repositoriesLegacyHint',
          'Connected to an older workspace service. Basic repository URLs remain available; update the service to edit repository names, roles, default branches, and descriptions.'
        )}
      </p>
      {urls.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {t('projectAssistant.noRepositories', 'No repositories linked to this workspace.')}
        </p>
      )}
      <ul className="divide-y divide-border">
        {urls.map((repositoryUrl) => (
          <LegacyRepositoryRow
            key={repositoryUrl}
            cloudProjectId={project.id}
            url={repositoryUrl}
            binding={bindingByCloneKey.get(safeCanonicalCloneKey(repositoryUrl)) ?? null}
            catalog={catalog}
            localCatalog={localCatalog}
            localSync={localSync}
            busy={busy}
            onSyncStateUpdated={onSyncStateUpdated}
            remove={
              editable
                ? () =>
                    store.updateProject(project, {
                      kind: 'repositories',
                      repositories: urls.filter((entry) => entry !== repositoryUrl)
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
              (await store.updateProject(project, { kind: 'repositories', repositories: nextUrls }))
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
    </>
  )
}

export function LegacyRepositoryRow({
  cloudProjectId,
  url,
  binding,
  catalog,
  localCatalog,
  localSync,
  busy,
  onSyncStateUpdated,
  remove
}: {
  cloudProjectId: string
  url: string
  binding: CloudRepositoryBindingState | null
  catalog: readonly Repo[]
  localCatalog: readonly Repo[]
  localSync: LocalSyncBridge | null
  busy: boolean
  onSyncStateUpdated: (state: ProjectLocalSyncState) => void
  remove?: () => Promise<boolean>
}) {
  const t = useTranslate()
  const row = useRepositoryRowActions({
    cloudProjectId,
    cloudRepositoryId: binding?.cloudRepositoryId ?? null,
    repositoryUrl: url,
    binding,
    catalog,
    localCatalog,
    localSync,
    onSyncStateUpdated
  })

  return (
    <li className="space-y-2 py-3">
      <div className="flex items-start gap-2">
        <FolderGit2 className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0">
          <p className="break-all text-sm font-medium">{deriveRepositoryName(url)}</p>
          <p className="select-all break-all font-mono text-xs text-muted-foreground">{url}</p>
        </div>
      </div>
      {row.selectedRepo && !row.isMissing ? (
        <RepositoryLocation repo={row.selectedRepo} />
      ) : binding?.localPath && !row.isMissing ? (
        <p className="flex items-start gap-2 break-all font-mono text-xs">
          <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
          {binding.localPath}
        </p>
      ) : row.isMissing ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t(
            'projectAssistant.directoryUnavailable',
            'The working directory is unavailable. Reconnect its host or link another folder.'
          )}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="w-44 justify-center"
          disabled={row.pending || row.isMissing}
          onClick={row.openOrCloneDirectory}
        >
          {row.primaryLabel}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={row.pending}
          aria-expanded={row.choosing}
          onClick={() => row.setChoosing(!row.choosing)}
        >
          {t('projectAssistant.linkDirectory', 'Link existing directory')}
        </Button>
        {remove && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy || row.pending}
            onClick={() => void remove()}
          >
            {t('projectAssistant.unlinkRepository', 'Remove from workspace')}
          </Button>
        )}
      </div>
      {row.choosing && (
        <RepositoryDirectoryChooser
          localCatalog={localCatalog}
          selectedRepoId={row.boundRepo?.id ?? row.selectedRepo?.id ?? ''}
          pending={row.pending}
          canReset={row.canReset}
          onSelectRepo={row.selectRepo}
          onBrowse={row.browseDirectory}
          onReset={row.resetDirectory}
        />
      )}
      {row.error && (
        <p role="alert" className="break-words text-xs text-destructive">
          {row.error}
        </p>
      )}
    </li>
  )
}
