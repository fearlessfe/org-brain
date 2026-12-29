import { FolderOpen } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type {
  ProjectFolderRequest,
  ProjectFolderState
} from '../../../../shared/remote-runtime/pairing/workspace-project-folder-contract'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogFooter,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { runGuardedAction, useDelayedBusy } from './use-repository-row-actions'

type Props = Omit<ProjectFolderRequest, 'change'> & { readOnly: boolean }

export function ProjectFolderSettings({
  projectId,
  projectName,
  expectedSubject,
  readOnly
}: Props) {
  const t = useTranslate()
  const [folder, setFolder] = useState<ProjectFolderState>()
  const [change, setChange] = useState<ProjectFolderRequest['change']>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const showBusy = useDelayedBusy(busy)
  const sync = window.api?.projectAssistantLocalSync
  const request = useCallback(
    (next?: ProjectFolderRequest['change']) =>
      sync.projectFolder({ projectId, projectName, expectedSubject, change: next }),
    [sync, projectId, projectName, expectedSubject]
  )
  useEffect(() => {
    if (!sync?.projectFolder || busy || change) {
      return
    }
    let active = true
    async function refresh() {
      try {
        const state = await request()
        if (active) {
          setFolder(state)
          setError(false)
        }
      } catch {
        if (active) {
          setError(true)
        }
      }
    }
    void refresh()
    window.addEventListener('focus', refresh)
    return () => {
      active = false
      window.removeEventListener('focus', refresh)
    }
  }, [sync, request, busy, change])
  if (!sync?.projectFolder) {
    return null
  }
  async function choose() {
    if (!folder) {
      return
    }
    setError(false)
    setBusy(true)
    await runGuardedAction(
      async () => {
        const path = await window.api.repos.pickFolder()
        if (path && (path !== folder.path || !folder.available)) {
          setChange({ path, expectedPath: folder.path })
        }
      },
      () => setError(true),
      () => setBusy(false)
    )
  }
  async function save() {
    if (!change || busy) {
      return
    }
    setBusy(true)
    setError(false)
    await runGuardedAction(
      async () => {
        setFolder(await request(change))
        setChange(undefined)
      },
      () => setError(true),
      () => setBusy(false)
    )
  }
  const restore = t('projectAssistant.folderRestore', 'Restore default folder')
  const title = t('projectAssistant.folderTitle', 'Project folder')
  const problem = error && (
    <p role="alert" className="text-xs text-destructive">
      {t(
        'projectAssistant.folderError',
        'Cannot access this folder. Check permissions or refresh and choose another folder.'
      )}
    </p>
  )
  if (!folder) {
    return problem || null
  }
  return (
    <section className="mx-auto w-full max-w-3xl space-y-2 border-b border-border py-3">
      <h2 className="text-base font-semibold">{title}</h2>
      <p className="text-xs text-muted-foreground">
        {t(
          'projectAssistant.folderUsage',
          'Choose the project folder for documents or a Git repository for code tasks.'
        )}
      </p>
      <p className="select-text break-all font-mono text-xs text-muted-foreground">{folder.path}</p>
      {!folder.available && (
        <p role="alert" className="text-xs text-destructive">
          {t(
            'projectAssistant.folderMissing',
            'Folder missing or replaced. Choose it again or restore the default folder.'
          )}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {!readOnly && (
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void choose()}>
            {t('projectAssistant.folderChoose', 'Choose a folder')}
          </Button>
        )}
        {folder.available && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void window.api.shell.openPath(folder.path, LOCAL_EXECUTION_HOST_ID)}
          >
            <FolderOpen className="size-4" />
            {t('projectAssistant.revealProjectFolder', 'Show project folder')}
          </Button>
        )}
        {!readOnly && folder.path !== folder.defaultPath && (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => setChange({ path: null, expectedPath: folder.path })}
          >
            {restore}
          </Button>
        )}
      </div>
      {!change && problem}
      <Dialog
        open={!!change}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setChange(undefined)
            setError(false)
          }
        }}
      >
        <DialogContent surface="security" size="form" scrollable initialFocus="cancel" busy={busy}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>
              {t(
                'projectAssistant.folderNotice',
                'Agents can modify files in the selected folder. Switching affects new tasks only. It does not move, merge or delete files. Running tasks keep their original folder.'
              )}
            </DialogDescription>
          </DialogHeader>
          <dl className="space-y-1 text-sm">
            <dt>{t('projectAssistant.folderCurrent', 'Current folder')}</dt>
            <dd className="select-text break-all font-mono text-xs text-muted-foreground">
              {folder.path}
            </dd>
            <dt>{t('projectAssistant.folderNext', 'Folder for new tasks')}</dt>
            <dd className="select-text break-all font-mono text-xs text-muted-foreground">
              {change?.path ?? folder.defaultPath}
            </dd>
          </dl>
          {problem}
          <DialogFooter>
            <Button
              variant="ghost"
              data-dialog-cancel
              disabled={busy}
              onClick={() => setChange(undefined)}
            >
              {t('projectAssistant.cancel', 'Cancel')}
            </Button>
            <Button className="w-52" disabled={busy || readOnly} onClick={() => void save()}>
              {showBusy
                ? t('projectAssistant.preparingDirectory', 'Preparing directory…')
                : change?.path === null
                  ? restore
                  : t('projectAssistant.folderConfirm', 'Confirm link')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
