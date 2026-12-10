import { AlertTriangle, ShieldAlert } from 'lucide-react'
import {
  deriveRepositoryName,
  type WorkspaceRepositoryItem,
  type WorkspaceRepositoryItemInput,
  type WorkspaceRepositoryRoleHint
} from '@orca-cloud/project-assistant-contract'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { ExistingLocalProjectLinkPreview } from '../../../../shared/project-assistant-local-sync'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { normalizeRepositoryUrl } from './ExecutionCheckoutFields'
import { WorkChoice } from './PlanWorkFields'

export const WORKSPACE_REPOSITORY_ROLES: readonly WorkspaceRepositoryRoleHint[] = [
  'frontend',
  'backend',
  'mobile',
  'infra',
  'docs',
  'monorepo',
  'other'
]

export function repositoryRoleLabel(t: Translate, role: WorkspaceRepositoryRoleHint): string {
  switch (role) {
    case 'frontend':
      return t('projectAssistant.repositoryRoleFrontend', 'Frontend')
    case 'backend':
      return t('projectAssistant.repositoryRoleBackend', 'Backend')
    case 'mobile':
      return t('projectAssistant.repositoryRoleMobile', 'Mobile')
    case 'infra':
      return t('projectAssistant.repositoryRoleInfra', 'Infrastructure')
    case 'docs':
      return t('projectAssistant.repositoryRoleDocs', 'Documentation')
    case 'monorepo':
      return t('projectAssistant.repositoryRoleMonorepo', 'Monorepo')
    case 'other':
      return t('projectAssistant.repositoryRoleOther', 'Other')
  }
}

export function toRepositoryItemInput(item: WorkspaceRepositoryItem): WorkspaceRepositoryItemInput {
  return {
    repositoryId: item.repositoryId,
    repositoryUrl: item.repositoryUrl,
    name: item.name,
    description: item.description,
    ...(item.defaultBranch ? { defaultBranch: item.defaultBranch } : {}),
    ...(item.roleHint ? { roleHint: item.roleHint } : {})
  }
}

export function suggestedRepositoryNamePlaceholder(rawUrl: string, fallback: string): string {
  const normalized = normalizeRepositoryUrl(rawUrl)
  if (!normalized) {
    return fallback
  }
  try {
    return deriveRepositoryName(normalized)
  } catch {
    return fallback
  }
}

export function RepositoryMismatchAlert({
  remoteUrl,
  pending,
  canReset,
  onRelink,
  onReset
}: {
  remoteUrl: string | null
  pending: boolean
  canReset: boolean
  onRelink: () => void
  onReset: () => void
}) {
  const t = useTranslate()
  return (
    <div
      role="alert"
      className="space-y-2 rounded-md border border-status-warning-border bg-status-warning-background p-3 text-xs text-status-warning-text"
    >
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 size-4 shrink-0" />
        <div className="min-w-0 space-y-1">
          <p className="font-medium">
            {t(
              'projectAssistant.remoteMismatchTitle',
              'Local git remote does not match the cloud repository URL.'
            )}
          </p>
          <p>
            {t(
              'projectAssistant.remoteMismatchDetail',
              'Orca did not overwrite .git/config. Re-link a matching directory or reset this binding.'
            )}
          </p>
          {remoteUrl && (
            <p className="break-all font-mono text-2xs">
              {t('projectAssistant.localRemoteUrl', 'Local remote: {{url}}', { url: remoteUrl })}
            </p>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" disabled={pending} onClick={onRelink}>
          {t('projectAssistant.relinkDirectory', 'Re-link directory')}
        </Button>
        {canReset && (
          <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={onReset}>
            {t('projectAssistant.resetBinding', 'Reset binding')}
          </Button>
        )}
      </div>
    </div>
  )
}

export function RepositoryDirectoryChooser({
  localCatalog,
  selectedRepoId,
  pending,
  canReset,
  onSelectRepo,
  onBrowse,
  onReset
}: {
  localCatalog: readonly Repo[]
  selectedRepoId: string
  pending: boolean
  canReset: boolean
  onSelectRepo: (repo: Repo) => void
  onBrowse: () => void
  onReset: () => void
}) {
  const t = useTranslate()
  return (
    <div className="space-y-2 rounded-md border border-border p-3">
      {localCatalog.length > 0 && (
        <WorkChoice
          title={t('projectAssistant.knownDirectories', 'Directories in Orca')}
          value={selectedRepoId}
          options={localCatalog.map((repo) => ({
            value: repo.id,
            label: [repo.displayName, repo.path].join(' · ')
          }))}
          disabled={pending}
          change={(repoId) => {
            const repo = localCatalog.find((entry) => entry.id === repoId)
            if (repo) {
              onSelectRepo(repo)
            }
          }}
        />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" disabled={pending} onClick={onBrowse}>
          {t('projectAssistant.browseDirectory', 'Browse this computer…')}
        </Button>
        {canReset && (
          <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={onReset}>
            {t('projectAssistant.resetDirectory', 'Use automatic location')}
          </Button>
        )}
      </div>
    </div>
  )
}

export function ConfirmRemoveRepositoryCard({
  name,
  disabled,
  onCancel,
  onConfirm
}: {
  name: string
  disabled: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const t = useTranslate()
  return (
    <div className="space-y-2 rounded-md border border-border p-3">
      <p className="text-xs text-muted-foreground">
        {t(
          'projectAssistant.removeRepositoryNonDestructiveNote',
          'Removing "{{name}}" unlinks it from this cloud workspace. Local files, repositories, and Git worktrees on your computer will not be deleted.',
          { name }
        )}
      </p>
      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={onCancel}>
          {t('projectAssistant.cancel', 'Cancel')}
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={disabled}
          onClick={onConfirm}
        >
          {t('projectAssistant.confirmRemoveRepository', 'Remove from workspace')}
        </Button>
      </div>
    </div>
  )
}

export function LocalProjectTrustPreview({
  preview
}: {
  preview: ExistingLocalProjectLinkPreview
}) {
  const t = useTranslate()
  const noneLabel = t('projectAssistant.linkPreviewNone', 'None')
  const groups = [
    [
      t('projectAssistant.linkPreviewExtraMembers', 'Additional local folders & repositories'),
      preview.extraMemberNames
    ],
    [t('projectAssistant.linkPreviewEnvVars', 'Environment variables'), preview.envVarNames],
    [t('projectAssistant.linkPreviewSecrets', 'Secrets & connectors'), preview.secretNames],
    [t('projectAssistant.linkPreviewMcpServers', 'MCP servers'), preview.mcpServerNames],
    [t('projectAssistant.linkPreviewHooks', 'Repositories with hooks'), preview.hookRepos]
  ] as const

  return (
    <div className="space-y-3 rounded-md border border-status-warning-border bg-status-warning-background p-3">
      <div className="flex items-start gap-2 text-xs text-status-warning-text">
        <ShieldAlert className="mt-0.5 size-4 shrink-0" />
        <p>
          {t(
            'projectAssistant.linkTrustTransferNotice',
            'Review what "{{displayName}}" brings into this workspace before confirming. Extra local members are preserved locally and never deleted by cloud sync.',
            { displayName: preview.displayName }
          )}
        </p>
      </div>
      <div className="space-y-2 text-xs">
        {groups.map(([label, items]) => (
          <div key={label} className="space-y-1">
            <p className="font-medium text-foreground">{label}</p>
            {items.length === 0 ? (
              <p className="text-muted-foreground">{noneLabel}</p>
            ) : (
              <div className="flex flex-wrap gap-1">
                {items.map((name) => (
                  <Badge key={name} variant="compactOutline" className="max-w-full">
                    <span className="truncate font-mono">{name}</span>
                  </Badge>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
