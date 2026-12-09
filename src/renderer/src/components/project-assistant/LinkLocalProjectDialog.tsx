import { useEffect, useId, useMemo, useState } from 'react'
import type {
  ExistingLocalProjectLinkPreview,
  LocalSyncBridge,
  ProjectLocalSyncState
} from '../../../../shared/project-assistant-local-sync'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useDelayedBusy } from './use-repository-row-actions'
import { LocalProjectTrustPreview } from './WorkspaceRepositoryControls'

type LinkLocalProjectDialogProps = {
  open: boolean
  cloudProjectId: string
  cloudProjectName: string
  currentLocalProjectId: string | null
  localSync: LocalSyncBridge
  onLinked: (state: ProjectLocalSyncState) => void
  onOpenChange: (open: boolean) => void
}

async function executeProjectLink(
  localSync: LocalSyncBridge,
  cloudProjectId: string,
  localProjectId: string,
  onLinked: (state: ProjectLocalSyncState) => void,
  onClose: () => void,
  onError: (message: string) => void,
  onSettled: () => void
): Promise<void> {
  try {
    const nextState = await localSync.linkExistingProject({
      cloudProjectId,
      localProjectId,
      confirmTrustTransfer: true
    })
    onLinked(nextState)
    onClose()
  } catch (cause) {
    onError(cause instanceof Error ? cause.message : String(cause))
  } finally {
    onSettled()
  }
}

export function LinkLocalProjectDialog(props: LinkLocalProjectDialogProps) {
  return props.open ? <OpenLinkLocalProjectDialog {...props} /> : null
}

function OpenLinkLocalProjectDialog({
  open,
  cloudProjectId,
  cloudProjectName,
  currentLocalProjectId,
  localSync,
  onLinked,
  onOpenChange
}: LinkLocalProjectDialogProps) {
  const t = useTranslate()
  const selectId = useId()
  const nativeProjects = useAppStore((s) => s.projects)
  const projectHostSetups = useAppStore((s) => s.projectHostSetups)

  const candidates = useMemo(
    () =>
      nativeProjects
        .filter((project) => {
          if (project.id === currentLocalProjectId) {
            return false
          }
          const setups = projectHostSetups.filter((setup) => setup.projectId === project.id)
          return setups.length === 0 || setups.some((setup) => setup.hostId === 'local')
        })
        .toSorted((a, b) => a.displayName.localeCompare(b.displayName)),
    [nativeProjects, projectHostSetups, currentLocalProjectId]
  )

  const [selectedProjectId, setSelectedProjectId] = useState('')
  const [preview, setPreview] = useState<ExistingLocalProjectLinkPreview | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const showPreviewLoading = useDelayedBusy(previewLoading)
  const showSubmitting = useDelayedBusy(submitting)

  useEffect(() => {
    if (!selectedProjectId) {
      setPreview(null)
      setPreviewLoading(false)
      return
    }
    let cancelled = false
    setPreview(null)
    setPreviewLoading(true)
    setError('')
    void localSync
      .previewExistingProjectLink({ localProjectId: selectedProjectId })
      .then((result) => {
        if (!cancelled) {
          setPreview(result)
          setPreviewLoading(false)
        }
      })
      .catch((cause) => {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : String(cause))
          setPreviewLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [selectedProjectId, localSync])

  const activePreview = preview?.localProjectId === selectedProjectId ? preview : null
  const canConfirm = Boolean(selectedProjectId && activePreview) && !previewLoading && !submitting

  function confirmLink() {
    if (!canConfirm) {
      return
    }
    setSubmitting(true)
    setError('')
    void executeProjectLink(
      localSync,
      cloudProjectId,
      selectedProjectId,
      onLinked,
      () => onOpenChange(false),
      setError,
      () => setSubmitting(false)
    )
  }

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !submitting && onOpenChange(nextOpen)}>
      <DialogContent
        surface="security"
        size="form"
        scrollable
        initialFocus="cancel"
        busy={submitting}
      >
        <DialogHeader>
          <DialogTitle>
            {t('projectAssistant.linkExistingProjectTitle', 'Link existing local project')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'projectAssistant.linkExistingProjectDescription',
              'Choose a local Orca project to back "{{name}}". Linking replaces the isolated cloud-managed project with the selected local project and its configuration.',
              { name: cloudProjectName }
            )}
          </DialogDescription>
        </DialogHeader>

        {candidates.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t(
              'projectAssistant.noLocalProjectsAvailable',
              'No other local Orca projects are available to link.'
            )}
          </p>
        ) : (
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor={selectId}>
                {t('projectAssistant.selectLocalProject', 'Local project')}
              </Label>
              <Select
                disabled={submitting}
                value={selectedProjectId}
                onValueChange={setSelectedProjectId}
              >
                <SelectTrigger id={selectId}>
                  <SelectValue
                    placeholder={t(
                      'projectAssistant.selectLocalProjectPlaceholder',
                      'Select a local project…'
                    )}
                  />
                </SelectTrigger>
                <SelectContent>
                  {candidates.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.displayName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {showPreviewLoading && (
              <div
                role="status"
                className="flex items-center gap-2 py-2 text-sm text-muted-foreground"
              >
                <LoadingSpinner className="size-4" />
                {t('projectAssistant.inspectingLocalProject', 'Inspecting local project…')}
              </div>
            )}

            {activePreview && <LocalProjectTrustPreview preview={activePreview} />}
          </div>
        )}

        {error && (
          <p role="alert" className="break-words text-xs text-destructive">
            {error}
          </p>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-dialog-cancel
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            {t('projectAssistant.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            size="sm"
            className="w-48 justify-center"
            disabled={!canConfirm}
            onClick={confirmLink}
          >
            {showSubmitting
              ? t('projectAssistant.linkingProject', 'Linking…')
              : t('projectAssistant.confirmLinkProject', 'Confirm and link project')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
