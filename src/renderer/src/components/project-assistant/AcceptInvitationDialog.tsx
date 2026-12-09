import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantError } from './AssistantFeedback'

export function AcceptInvitationDialog({
  open,
  onOpenChange,
  store,
  state
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  store: ProjectAssistantStore
  state: AssistantState
}) {
  const t = useTranslate()
  const inputId = useId()
  const [token, setToken] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const trimmed = token.trim()
  const busy = state.pending !== null
  const validToken = trimmed.length >= 16 && trimmed.length <= 256

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) {
          return
        }
        if (!next) {
          setToken('')
          setSubmitted(false)
          store.clearError()
        }
        onOpenChange(next)
      }}
    >
      <DialogContent size="form" surface="security" busy={busy}>
        <DialogHeader>
          <DialogTitle>{t('projectAssistant.joinWorkspace', 'Join workspace')}</DialogTitle>
          <DialogDescription>
            {t(
              'projectAssistant.joinWorkspaceDescription',
              'Paste an invitation token to join a shared workspace.'
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={async (event) => {
            event.preventDefault()
            if (busy || !validToken) {
              return
            }
            setSubmitted(true)
            const accepted = await store.acceptProjectInvitation(trimmed)
            if (accepted) {
              setToken('')
              setSubmitted(false)
              onOpenChange(false)
            }
          }}
        >
          <div className="space-y-2">
            <Label htmlFor={inputId}>
              {t('projectAssistant.invitationToken', 'Invitation token')}
            </Label>
            <Input
              id={inputId}
              value={token}
              autoFocus
              required
              minLength={16}
              maxLength={256}
              disabled={busy}
              aria-invalid={Boolean(trimmed) && !validToken}
              placeholder={t(
                'projectAssistant.invitationTokenPlaceholder',
                'Paste invitation token'
              )}
              onChange={(event) => {
                setToken(event.target.value)
                if (submitted) {
                  setSubmitted(false)
                  store.clearError()
                }
              }}
            />
            <p className="text-xs text-muted-foreground">
              {t(
                'projectAssistant.invitationTokenHelp',
                'Enter the token from an email or shareable workspace invitation.'
              )}
            </p>
          </div>
          {submitted && state.actionError && <AssistantError error={state.actionError} />}
          <DialogFooter>
            <DialogCancel variant="ghost" />
            <Button type="submit" size="sm" disabled={busy || !validToken}>
              {t('projectAssistant.joinWorkspace', 'Join workspace')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
