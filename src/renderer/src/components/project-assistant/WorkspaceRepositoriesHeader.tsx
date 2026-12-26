import { AlertTriangle, FolderOpen, GitBranch, Link2, MonitorCheck } from 'lucide-react'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type {
  DesktopExecutionHostStatus,
  ProjectLocalSyncState
} from '../../../../shared/project-assistant-local-sync'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { branchName } from '@/lib/source-control/branches/branch-name'
import { useRepos } from '@/store/repos/use-repository-catalog'
import { useWorktreesForRepo } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { repositoryDirectories } from './workspace-repository-directory'

export function DesktopHostStatusBadge({
  hostStatus,
  onReenable,
  reenabling = false
}: {
  hostStatus: DesktopExecutionHostStatus
  onReenable?: () => void
  reenabling?: boolean
}) {
  const t = useTranslate()
  switch (hostStatus.status) {
    case 'ready':
      return (
        <Badge variant="compactOutline">
          <MonitorCheck className="size-3 text-status-success" />
          {t('projectAssistant.desktopHostReady', 'Desktop host ready')}
        </Badge>
      )
    case 'registering':
      return (
        <Badge variant="compactMuted">
          <LoadingSpinner className="size-3" />
          {t('projectAssistant.desktopHostRegistering', 'Desktop host registering…')}
        </Badge>
      )
    case 'signed-out':
      return (
        <Badge variant="compactMuted">
          {t('projectAssistant.desktopHostSignedOut', 'Desktop host signed out')}
        </Badge>
      )
    case 'error':
      return (
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="warning">
            <AlertTriangle className="size-3" />
            {hostStatus.revoked
              ? t('projectAssistant.desktopHostRevoked', 'Desktop host revoked')
              : t('projectAssistant.desktopHostError', 'Desktop host error')}
          </Badge>
          {hostStatus.revoked && onReenable && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={reenabling}
              onClick={onReenable}
            >
              {reenabling
                ? t('projectAssistant.reenablingDesktopHost', 'Re-enabling…')
                : t('projectAssistant.reenableDesktopHost', 'Re-enable desktop host')}
            </Button>
          )}
        </div>
      )
  }
}

export function LocalProjectLinkSummary({
  syncState,
  onOpenLinkDialog
}: {
  syncState: ProjectLocalSyncState
  onOpenLinkDialog: () => void
}) {
  const t = useTranslate()
  const { projectFolder } = syncState
  const linkedLabel =
    syncState.linkMode === 'user-linked'
      ? t('projectAssistant.linkedLocalProject', 'Linked local project: {{name}}', {
          name: syncState.localProjectName || syncState.localProjectId || ''
        })
      : syncState.linkMode === 'cloud-managed'
        ? t('projectAssistant.cloudManagedLocalProject', 'Cloud-managed local project')
        : t('projectAssistant.localProjectNotSynced', 'Not synced to a local project yet')

  return (
    <div className="space-y-2 rounded-md border border-border px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Badge variant={syncState.linkMode === 'user-linked' ? 'compactOutline' : 'compactMuted'}>
            <Link2 className="size-3" />
            <span className="truncate">{linkedLabel}</span>
          </Badge>
          {syncState.linkMode === 'cloud-managed' && syncState.localProjectName && (
            <span className="truncate text-xs text-muted-foreground">
              {syncState.localProjectName}
            </span>
          )}
        </div>
        <Button type="button" variant="outline" size="sm" onClick={onOpenLinkDialog}>
          {t('projectAssistant.linkExistingLocalProject', 'Link existing local project…')}
        </Button>
      </div>
      {projectFolder && (
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 select-text break-all font-mono text-xs text-muted-foreground">
            {projectFolder}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void window.api.shell.openPath(projectFolder, LOCAL_EXECUTION_HOST_ID)}
          >
            <FolderOpen className="size-3" />
            {t('projectAssistant.revealProjectFolder', 'Show project folder')}
          </Button>
        </div>
      )}
      {syncState.localOnlyMembers.length > 0 && (
        <div className="space-y-1 border-t border-border pt-2">
          <p className="text-2xs font-medium text-muted-foreground">
            {t(
              'projectAssistant.preservedLocalOnlyMembers',
              'Preserved local-only directories (not synced to cloud)'
            )}
          </p>
          <ul className="space-y-1">
            {syncState.localOnlyMembers.map((member) => (
              <li
                key={member.localMemberId}
                className="flex flex-wrap items-center gap-1.5 text-xs"
              >
                <span className="font-medium">{member.displayName}</span>
                <Badge variant="compactSubtle">{member.kind}</Badge>
                {member.path && (
                  <span className="break-all font-mono text-2xs text-muted-foreground">
                    {member.path}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

export function RepositoryLocation({ repo }: { repo: Repo }) {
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
