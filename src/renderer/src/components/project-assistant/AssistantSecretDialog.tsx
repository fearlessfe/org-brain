import { useId, useRef, useState } from 'react'
import type { CloudSecretReceipt, CloudSecretRequest } from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantSecretFeedback, AssistantSecretDetails } from './AssistantSecretFeedback'
import { AssistantSecretInput, type SecretInputControl } from './AssistantSecretInput'

type Action = 'ready' | 'working' | 'unknown' | CloudSecretReceipt['status']
export function AssistantSecretDialog({
  request,
  availability,
  actions,
  onClose
}: {
  request: CloudSecretRequest
  availability: 'ready' | 'ended' | 'unavailable'
  actions: Pick<ProjectAssistantStore['secrets'], 'submit' | 'resolve'>
  onClose: () => void
}) {
  const id = useId()
  const input = useRef<SecretInputControl>(null)
  const working = useRef(false)
  const title = useRef<HTMLHeadingElement>(null)
  const [action, setAction] = useState<Action>('ready')
  const insecure = isWebClientLocation() && !window.isSecureContext
  const state =
    action !== 'ready'
      ? action
      : insecure
        ? 'insecure-page'
        : availability === 'unavailable'
          ? 'unconfirmed'
          : availability
  async function perform(value?: string) {
    if (state !== 'ready' || working.current) {
      return
    }
    input.current?.clear()
    working.current = true
    setAction('working')
    try {
      const result =
        value === undefined
          ? await actions.resolve(request, 'approve')
          : await actions.submit(request, value)
      setAction(
        result.kind === 'ok'
          ? result.value.status
          : result.error.code === 'cancelled'
            ? 'cancelled'
            : 'unknown'
      )
      if (
        result.kind === 'ok' &&
        (result.value.status === 'submitted' ||
          result.value.status === 'approved' ||
          result.value.status === 'succeeded')
      ) {
        onClose()
      }
    } catch {
      setAction('unknown')
    } finally {
      working.current = false
    }
  }
  function close() {
    if (working.current) {
      return
    }
    input.current?.clear()
    if (state === 'ready') {
      void actions.resolve(request, 'cancel').catch(() => {})
    }
    onClose()
  }
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        className="max-h-[calc(100vh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto]"
        showCloseButton={false}
        onInteractOutside={(event) => event.preventDefault()}
        onOpenAutoFocus={(event) => {
          if (request.kind === 'use') {
            event.preventDefault()
            title.current?.focus()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1}>
            {request.kind === 'upload'
              ? translate(
                  'components.native-chat.secretUpload.requestTitle',
                  'Agent requested a credential'
                )
              : translate(
                  'components.native-chat.secretUse.title',
                  'Agent requests to use a credential'
                )}
          </DialogTitle>
          <DialogDescription>
            {request.kind === 'upload'
              ? translate(
                  'projectAssistant.secretInputDescription',
                  'Save this secret to your account on {{server}} for future tasks. The agent cannot see its value.',
                  { server: request.serverName }
                )
              : translate(
                  'projectAssistant.secretUseDescription',
                  'This program will receive your saved secret directly. Review the program and arguments before allowing it to run. The agent receives only the result.'
                )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 overflow-y-auto scrollbar-sleek">
          <AssistantSecretDetails request={request} />
          {request.kind === 'upload' && (state === 'ready' || state === 'working') && (
            <AssistantSecretInput
              key={request.id}
              id={id}
              ref={input}
              disabled={state !== 'ready'}
              onSubmit={(value) => void perform(value)}
            />
          )}
          <AssistantSecretFeedback state={state} />
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={state === 'working'} onClick={close}>
            {state === 'ready'
              ? translate('components.native-chat.secretUpload.decline', 'Decline')
              : translate('components.native-chat.secretUpload.done', 'Done')}
          </Button>
          {(state === 'ready' || state === 'working') &&
            (request.kind === 'upload' ? (
              <Button type="submit" form={id} disabled={state === 'working'}>
                {translate('components.native-chat.secretUpload.title', 'Upload secret')}
              </Button>
            ) : (
              <Button type="button" disabled={state === 'working'} onClick={() => void perform()}>
                {translate('components.native-chat.secretUse.approve', 'Allow once')}
              </Button>
            ))}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
