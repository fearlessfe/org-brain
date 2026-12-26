import { useState } from 'react'
import { AlertTriangle, FolderGit2, FolderOpen, GitBranch, Pencil, Trash2 } from 'lucide-react'
import type {
  WorkspaceRepositoryItem,
  WorkspaceRepositoryItemInput
} from '@orca-cloud/project-assistant-contract'
import type { Repo } from '../../../../shared/repository/repo-types'
import type {
  CloudRepositoryBindingState,
  LocalSyncBridge,
  ProjectLocalSyncState
} from '../../../../shared/project-assistant-local-sync'
import { SecuritySurface } from '@/components/ui/security-surface'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useRepositoryRowActions } from './use-repository-row-actions'
import { RepositoryLocation } from './WorkspaceRepositoriesHeader'
import {
  ConfirmRemoveRepositoryCard,
  RepositoryDirectoryChooser,
  RepositoryMismatchAlert,
  repositoryRoleLabel,
  toRepositoryItemInput
} from './WorkspaceRepositoryControls'
import { AddRepositoryForm, EditRepositoryForm } from './WorkspaceRepositoryForms'

export function StructuredRepositoriesSection({
  cloudProjectId,
  items,
  bindingByRepoId,
  catalog,
  localCatalog,
  localSync,
  editable,
  busy,
  onSyncStateUpdated,
  onSaveItems
}: {
  cloudProjectId: string
  items: readonly WorkspaceRepositoryItem[]
  bindingByRepoId: ReadonlyMap<string, CloudRepositoryBindingState>
  catalog: readonly Repo[]
  localCatalog: readonly Repo[]
  localSync: LocalSyncBridge | null
  editable: boolean
  busy: boolean
  onSyncStateUpdated: (state: ProjectLocalSyncState) => void
  onSaveItems: (nextItems: WorkspaceRepositoryItemInput[]) => Promise<boolean>
}) {
  const t = useTranslate()
  return (
    <>
      {items.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {t('projectAssistant.noRepositories', 'No repositories linked to this workspace.')}
        </p>
      )}
      <ul className="divide-y divide-border">
        {items.map((item) => (
          <StructuredRepositoryRow
            key={item.repositoryId}
            cloudProjectId={cloudProjectId}
            item={item}
            allItems={items}
            binding={bindingByRepoId.get(item.repositoryId) ?? null}
            catalog={catalog}
            localCatalog={localCatalog}
            localSync={localSync}
            editable={editable}
            busy={busy}
            onSyncStateUpdated={onSyncStateUpdated}
            onSaveItems={onSaveItems}
          />
        ))}
      </ul>
      {editable && <AddRepositoryForm items={items} busy={busy} onSave={onSaveItems} />}
    </>
  )
}

export function StructuredRepositoryRow({
  cloudProjectId,
  item,
  allItems,
  binding,
  catalog,
  localCatalog,
  localSync,
  editable,
  busy,
  onSyncStateUpdated,
  onSaveItems
}: {
  cloudProjectId: string
  item: WorkspaceRepositoryItem
  allItems: readonly WorkspaceRepositoryItem[]
  binding: CloudRepositoryBindingState | null
  catalog: readonly Repo[]
  localCatalog: readonly Repo[]
  localSync: LocalSyncBridge | null
  editable: boolean
  busy: boolean
  onSyncStateUpdated: (state: ProjectLocalSyncState) => void
  onSaveItems: (nextItems: WorkspaceRepositoryItemInput[]) => Promise<boolean>
}) {
  const t = useTranslate()
  const localOnly = item.repositoryUrl.startsWith('local-git://')
  const [editing, setEditing] = useState(false)
  const [confirmingRemove, setConfirmingRemove] = useState(false)
  const row = useRepositoryRowActions({
    cloudProjectId,
    cloudRepositoryId: item.repositoryId,
    repositoryUrl: item.repositoryUrl,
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
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <p className="break-all text-sm font-medium">{item.name}</p>
            {item.roleHint && (
              <Badge variant="compactMuted">{repositoryRoleLabel(t, item.roleHint)}</Badge>
            )}
            {item.defaultBranch && (
              <Badge variant="compactSubtle">
                <GitBranch className="size-3" />
                <span className="font-mono">{item.defaultBranch}</span>
              </Badge>
            )}
            {row.isMismatch && (
              <Badge variant="warning">
                <AlertTriangle className="size-3" />
                {t('projectAssistant.remoteMismatchBadge', 'Remote mismatch')}
              </Badge>
            )}
            {row.isPendingConfirmation && (
              <Badge variant="warning">
                {t('projectAssistant.pendingConfirmationBadge', 'Confirmation required')}
              </Badge>
            )}
            {row.hasHooks && !row.isPendingConfirmation && !row.isMismatch && !row.isMissing && (
              <Badge variant={row.hooksTrusted ? 'secondary' : 'compactMuted'}>
                {row.hooksTrusted
                  ? t('projectAssistant.hooksTrustedBadge', 'Setup hooks trusted')
                  : t('projectAssistant.hooksDisabledBadge', 'Setup hooks skipped')}
              </Badge>
            )}
            {row.isMissing && (
              <Badge variant="compactMuted">
                {t('projectAssistant.directoryMissingBadge', 'Directory unavailable')}
              </Badge>
            )}
          </div>
          <p className="select-all break-all font-mono text-xs text-muted-foreground">
            {localOnly
              ? t('projectAssistant.repoNoOrigin', 'Local Git repository without a remote')
              : item.repositoryUrl}
          </p>
          {item.description && (
            <p className="break-words text-xs text-muted-foreground">{item.description}</p>
          )}
        </div>
      </div>

      {row.isMismatch && (
        <RepositoryMismatchAlert
          remoteUrl={binding?.remoteUrl ?? null}
          pending={row.pending}
          canReset={Boolean(localSync)}
          onRelink={() => row.setChoosing(true)}
          onReset={row.resetDirectory}
        />
      )}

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

      {row.isPendingConfirmation && localSync && (
        <SecuritySurface>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <p className="text-muted-foreground">
              {t(
                'projectAssistant.confirmAutoDetectedRepositoryNotice',
                'Confirm this matching local repository before local agent tasks can access it.'
              )}
            </p>
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={row.pending}
              onClick={row.confirmRepository}
            >
              {t('projectAssistant.confirmRepository', 'Confirm repository')}
            </Button>
          </div>
        </SecuritySurface>
      )}

      {row.hasHooks &&
        !row.isPendingConfirmation &&
        !row.isMismatch &&
        !row.isMissing &&
        localSync && (
          <SecuritySurface>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <p className="text-muted-foreground">
                {row.hooksTrusted
                  ? t(
                      'projectAssistant.hooksTrustedNotice',
                      'Repository setup hooks are authorized for local write worktrees in this workspace.'
                    )
                  : t(
                      'projectAssistant.hooksUntrustedNotice',
                      'Repository setup hooks are skipped by default for cloud-dispatched worktrees until you trust them.'
                    )}
              </p>
              <Button
                type="button"
                size="xs"
                variant={row.hooksTrusted ? 'ghost' : 'outline'}
                disabled={row.pending}
                onClick={() => row.setHooksTrusted(!row.hooksTrusted)}
              >
                {row.hooksTrusted
                  ? t('projectAssistant.revokeHooksTrust', 'Skip setup hooks')
                  : t('projectAssistant.trustSetupHooks', 'Trust setup hooks')}
              </Button>
            </div>
          </SecuritySurface>
        )}

      <div className="flex flex-wrap items-center gap-2">
        {!row.isMismatch && (!localOnly || !!binding?.localRepoId) && (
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
        )}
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
        {editable && !localOnly && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy || row.pending}
            aria-expanded={editing}
            onClick={() => {
              setEditing(!editing)
              setConfirmingRemove(false)
            }}
          >
            <Pencil className="size-3.5" />
            {t('projectAssistant.editRepository', 'Edit')}
          </Button>
        )}
        {editable && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy || row.pending}
            aria-expanded={confirmingRemove}
            onClick={() => {
              setConfirmingRemove(!confirmingRemove)
              setEditing(false)
            }}
          >
            <Trash2 className="size-3.5" />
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

      {editing && (
        <EditRepositoryForm
          item={item}
          items={allItems}
          busy={busy}
          onSave={onSaveItems}
          onCancel={() => setEditing(false)}
        />
      )}

      {confirmingRemove && (
        <ConfirmRemoveRepositoryCard
          name={item.name}
          disabled={busy || row.pending}
          onCancel={() => setConfirmingRemove(false)}
          onConfirm={() =>
            void row.perform(async () => {
              const nextItems = allItems
                .filter((entry) => entry.repositoryId !== item.repositoryId)
                .map(toRepositoryItemInput)
              if (await onSaveItems(nextItems)) {
                setConfirmingRemove(false)
              }
            })
          }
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
