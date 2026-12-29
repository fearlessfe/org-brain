import { useState } from 'react'
import type { LocalSyncBridge } from '../../../../shared/project-assistant-local-sync'
import { repositoryMessages } from '../../../../shared/project-assistant-repository-errors'
import type {
  DesktopRepositoriesParams,
  PairedRepoPreview
} from '../../../../shared/remote-runtime/pairing/workspace-repositories-contract'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogFooter,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { runGuardedAction } from './use-repository-row-actions'

type Props = Omit<DesktopRepositoriesParams, 'action'> & {
  sync: LocalSyncBridge
  revision: number
  disabled: boolean
  onSaved: () => void
}

export function LinkGitRepository({ sync, revision, disabled, onSaved, ...request }: Props) {
  const t = useTranslate()
  const [remote, setRemote] = useState(false)
  const [url, setUrl] = useState('')
  const [preview, setPreview] = useState<{ selection: PairedRepoPreview; revision: number }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const problems = repositoryMessages(t)
  const local = t('projectAssistant.repoLocal', 'Link local Git repository')
  const clone = t('projectAssistant.repoRemote', 'Clone and link')
  const problem = error && (
    <p role="alert" className="text-xs text-destructive">
      {error}
    </p>
  )
  function reset() {
    setRemote(false)
    setUrl('')
    setPreview(undefined)
    setError('')
  }
  async function submit(action?: DesktopRepositoriesParams['action']) {
    if (busy || disabled) {
      return
    }
    setBusy(true)
    setError('')
    await runGuardedAction(
      async () => {
        if (!action) {
          const path = await window.api.repos.pickFolder()
          if (!path) {
            return
          }
          action = { kind: 'inspect', path }
        }
        const result = await sync.manageRepositories({ ...request, action })
        if (result.kind === 'error') {
          setError(problems[result.code])
        } else if (result.kind === 'preview') {
          setPreview({ selection: result.selection, revision })
        } else if (result.kind === 'saved') {
          reset()
          onSaved()
        }
      },
      () => setError(problems.access),
      () => setBusy(false)
    )
  }
  const open = remote || !!preview
  const selection = preview?.selection
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" disabled={busy || disabled} onClick={() => void submit()}>
        {local}
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={busy || disabled}
        onClick={() => {
          reset()
          setRemote(true)
        }}
      >
        {clone}
      </Button>
      {!open && problem}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next && !busy) {
            reset()
          }
        }}
      >
        <DialogContent surface="security" size="form" scrollable initialFocus="cancel" busy={busy}>
          <DialogHeader>
            <DialogTitle>{remote ? clone : local}</DialogTitle>
            <DialogDescription>
              {selection
                ? t(
                    'projectAssistant.repoNotice',
                    'The project shares the repository name and remote address, if available. The path stays on this computer and your paired device. Agents can use this repository for tasks.'
                  )
                : t(
                    'projectAssistant.repoAuto',
                    'Orca checks registered repositories and the default clone location first. Confirm the destination before downloading.'
                  )}
            </DialogDescription>
          </DialogHeader>
          {selection ? (
            <div className="space-y-1 text-sm">
              {selection.clone
                ? t('projectAssistant.repoDestination', 'Clone location')
                : t('projectAssistant.repoReuse', 'Use existing checkout')}
              <p className="select-text break-all font-mono text-xs text-muted-foreground">
                {selection.path}
              </p>
              <p className="select-text break-all text-xs">
                {selection.url ??
                  t('projectAssistant.repoNoOrigin', 'Local Git repository without a remote')}
              </p>
            </div>
          ) : (
            <Input
              disabled={busy}
              aria-label={t('projectAssistant.repoAddress', 'Git repository URL')}
              placeholder={t('projectAssistant.repoAddress', 'Git repository URL')}
              value={url}
              onChange={(event) => setUrl(event.target.value)}
            />
          )}
          {problem}
          <DialogFooter>
            <Button variant="ghost" data-dialog-cancel disabled={busy} onClick={reset}>
              {t('projectAssistant.cancel', 'Cancel')}
            </Button>
            <Button
              disabled={disabled || busy || (!preview && !url.trim())}
              onClick={() =>
                void submit(preview ? { kind: 'link', ...preview } : { kind: 'resolve', url })
              }
            >
              {busy
                ? selection?.clone
                  ? t('projectAssistant.repoCloning', 'Cloning and linking…')
                  : t('projectAssistant.repoChecking', 'Checking repository…')
                : !selection
                  ? t('projectAssistant.repoResolve', 'Find or clone')
                  : selection.clone
                    ? clone
                    : t('projectAssistant.folderConfirm', 'Confirm link')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
