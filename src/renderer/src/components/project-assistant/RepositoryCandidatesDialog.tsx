import { useId, useState } from 'react'
import { Laptop, MessageSquareText } from 'lucide-react'
import type {
  ApiError,
  Project,
  WorkspaceRepositoryItem,
  WorkspaceRepositoryRoleHint
} from '@orca-cloud/project-assistant-contract'
import type { ProjectLocalSyncState } from '../../../../shared/project-assistant-local-sync'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantError } from './AssistantFeedback'
import { appendWorkspaceRepositories } from './append-workspace-repositories'
import {
  candidateToRepositoryInput,
  type RepositoryCandidate
} from './conversation-repository-candidates'
import { repositoryRoleLabel, WORKSPACE_REPOSITORY_ROLES } from './WorkspaceRepositoryControls'

const NO_ROLE_VALUE = '__none__'

type CandidateOverride = {
  name?: string
  defaultBranch?: string
  roleHint?: WorkspaceRepositoryRoleHint | ''
}

function isRoleHint(value: string): value is WorkspaceRepositoryRoleHint {
  return WORKSPACE_REPOSITORY_ROLES.some((role) => role === value)
}

export type RepositoryCandidatesDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  candidates: readonly RepositoryCandidate[]
  defaultSelectConversation?: boolean
  project: Project
  store: ProjectAssistantStore
  onSaved?: (outcome: {
    structured?: { revision: number; items: WorkspaceRepositoryItem[] }
    syncState?: ProjectLocalSyncState
  }) => void
}

export function RepositoryCandidatesDialog(props: RepositoryCandidatesDialogProps) {
  return props.open ? <OpenRepositoryCandidatesDialog {...props} /> : null
}

function OpenRepositoryCandidatesDialog({
  open,
  onOpenChange,
  candidates,
  defaultSelectConversation = true,
  project,
  store,
  onSaved
}: RepositoryCandidatesDialogProps) {
  const t = useTranslate()
  const baseId = useId()
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => {
    const initial = new Set<string>()
    for (const item of candidates) {
      if (defaultSelectConversation && item.source !== 'local' && !item.assistantOnly) {
        initial.add(item.cloneKey)
      }
    }
    return initial
  })
  const [overrides, setOverrides] = useState<Record<string, CandidateOverride>>({})
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)

  const conversationItems = candidates.filter((item) => item.source !== 'local')
  const localItems = candidates.filter((item) => item.source === 'local')
  const selectedCandidates = candidates.filter((item) => selectedKeys.has(item.cloneKey))

  const toggleKey = (cloneKey: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(cloneKey)) {
        next.delete(cloneKey)
      } else {
        next.add(cloneKey)
      }
      return next
    })
  }

  const updateOverride = (cloneKey: string, patch: CandidateOverride) => {
    setOverrides((prev) => ({
      ...prev,
      [cloneKey]: { ...prev[cloneKey], ...patch }
    }))
  }

  const handleConfirm = async () => {
    if (selectedCandidates.length === 0 || submitting) {
      return
    }
    setSubmitting(true)
    setError(null)
    const additions = selectedCandidates.map((item) => {
      const edit = overrides[item.cloneKey]
      const role = edit?.roleHint !== undefined ? edit.roleHint || undefined : item.roleHint
      return candidateToRepositoryInput({
        repositoryUrl: item.repositoryUrl,
        name: edit?.name ?? item.name,
        defaultBranch: edit?.defaultBranch ?? item.defaultBranch,
        roleHint: role
      })
    })
    const result = await appendWorkspaceRepositories({ project, store, additions }).finally(() =>
      setSubmitting(false)
    )
    if (result.kind === 'error') {
      setError(result.error)
      return
    }
    onSaved?.({ structured: result.structured, syncState: result.syncState })
    onOpenChange(false)
  }

  const renderGroup = (title: string, items: readonly RepositoryCandidate[]) => {
    if (items.length === 0) {
      return null
    }
    return (
      <div className="space-y-2">
        <h3 className="text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
          {title}
        </h3>
        <ul className="divide-y divide-border rounded-md border border-border">
          {items.map((item, index) => {
            const checked = selectedKeys.has(item.cloneKey)
            const edit = overrides[item.cloneKey]
            const currentName = edit?.name ?? item.name
            const currentBranch = edit?.defaultBranch ?? item.defaultBranch ?? ''
            const currentRole = edit?.roleHint !== undefined ? edit.roleHint : (item.roleHint ?? '')
            const rowId = `${baseId}-${item.source}-${index}`

            return (
              <li key={item.cloneKey} className="space-y-2.5 p-3">
                <div className="flex items-start gap-2.5">
                  <Checkbox
                    id={rowId}
                    checked={checked}
                    disabled={submitting}
                    onCheckedChange={() => toggleKey(item.cloneKey)}
                    className="mt-0.5"
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Label htmlFor={rowId} variant="control" className="cursor-pointer">
                        {currentName || item.name}
                      </Label>
                      {item.source !== 'local' && (
                        <Badge variant="compactSubtle">
                          <MessageSquareText className="size-3" />
                          {t('projectAssistant.candidateFromChat', 'From chat')}
                        </Badge>
                      )}
                      {item.source !== 'conversation' && (
                        <Badge variant="compactMuted">
                          <Laptop className="size-3" />
                          {t('projectAssistant.candidateLocalOrca', 'Local Orca')}
                        </Badge>
                      )}
                    </div>
                    <p className="break-all font-mono text-xs text-muted-foreground">
                      {item.repositoryUrl}
                    </p>
                    {item.reason && <p className="text-xs text-muted-foreground">{item.reason}</p>}
                  </div>
                </div>

                {checked && (
                  <div className="grid gap-2 pl-6 sm:grid-cols-3">
                    <div className="space-y-1">
                      <Label htmlFor={`${rowId}-name`} variant="settings">
                        {t('projectAssistant.repositoryName', 'Display name')}
                      </Label>
                      <Input
                        id={`${rowId}-name`}
                        value={currentName}
                        maxLength={120}
                        disabled={submitting}
                        onChange={(e) => updateOverride(item.cloneKey, { name: e.target.value })}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor={`${rowId}-role`} variant="settings">
                        {t('projectAssistant.repositoryRole', 'Role')}
                      </Label>
                      <Select
                        disabled={submitting}
                        value={currentRole || NO_ROLE_VALUE}
                        onValueChange={(val) =>
                          updateOverride(item.cloneKey, { roleHint: isRoleHint(val) ? val : '' })
                        }
                      >
                        <SelectTrigger id={`${rowId}-role`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NO_ROLE_VALUE}>
                            {t('projectAssistant.repositoryRoleNone', 'Unspecified')}
                          </SelectItem>
                          {WORKSPACE_REPOSITORY_ROLES.map((role) => (
                            <SelectItem key={role} value={role}>
                              {repositoryRoleLabel(t, role)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor={`${rowId}-branch`} variant="settings">
                        {t('projectAssistant.repositoryDefaultBranch', 'Default branch')}
                      </Label>
                      <Input
                        id={`${rowId}-branch`}
                        value={currentBranch}
                        maxLength={200}
                        disabled={submitting}
                        placeholder={t(
                          'projectAssistant.repositoryDefaultBranchPlaceholder',
                          'main'
                        )}
                        onChange={(e) =>
                          updateOverride(item.cloneKey, { defaultBranch: e.target.value })
                        }
                      />
                    </div>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      </div>
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {t('projectAssistant.selectRepositoriesTitle', 'Add repositories to workspace')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'projectAssistant.selectRepositoriesDescription',
              'Select one or more repositories detected from the conversation or your local Orca catalog.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] space-y-4 overflow-y-auto scrollbar-sleek pr-1">
          {error && <AssistantError error={error} />}
          {candidates.length > 1 && (
            <div className="flex items-center justify-end gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={submitting || selectedKeys.size === candidates.length}
                onClick={() => setSelectedKeys(new Set(candidates.map((item) => item.cloneKey)))}
              >
                {t('projectAssistant.selectAllCandidates', 'Select all')}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={submitting || selectedKeys.size === 0}
                onClick={() => setSelectedKeys(new Set())}
              >
                {t('projectAssistant.clearCandidateSelection', 'Clear selection')}
              </Button>
            </div>
          )}
          {renderGroup(
            t('projectAssistant.candidatesFromConversationHeading', 'Detected in conversation'),
            conversationItems
          )}
          {renderGroup(
            t('projectAssistant.candidatesFromLocalHeading', 'Available in local Orca'),
            localItems
          )}
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            {t('projectAssistant.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            disabled={selectedCandidates.length === 0 || submitting}
            onClick={() => void handleConfirm()}
          >
            {t('projectAssistant.addSelectedRepositories', 'Add selected ({{count}})', {
              count: selectedCandidates.length
            })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
