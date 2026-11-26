import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  NATIVE_CHAT_SECRET_COMMAND_TIMEOUT_MS,
  type NativeChatSecretUseApproval,
  type NativeChatSecretUseRequest
} from '../../../../shared/native-chat-secret'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

type UseState = 'ready' | 'approving' | 'unknown' | 'insecure-page' | NativeChatSecretUseApproval

export function NativeChatSecretUseDialog({
  target,
  serverName,
  request,
  runtimeId,
  revision,
  ended,
  onApprovalStarted,
  onRequestClosed
}: {
  target: RuntimeClientTarget
  serverName?: string
  request: NativeChatSecretUseRequest
  runtimeId: string
  revision?: number
  ended: boolean
  onApprovalStarted: () => void
  onRequestClosed: () => void
}) {
  const [approval, setApproval] = useState<UseState>('ready')
  const [showProgress, setShowProgress] = useState(false)
  const approving = useRef(false)
  const title = useRef<HTMLHeadingElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const insecurePage = isWebClientLocation() && !window.isSecureContext
  const state =
    approval !== 'ready'
      ? approval
      : insecurePage
        ? 'insecure-page'
        : ended
          ? 'request-ended'
          : 'ready'
  const address = { id: request.id, sessionId: request.sessionId, expectedRuntimeId: runtimeId }
  const routeOptions = {
    expectedEnvironmentPairingRevision: revision,
    expectedEnvironmentRuntimeId: runtimeId,
    skipCompatibilityCheck: true
  }

  useEffect(() => {
    if (state === 'ready') {
      return
    }
    if (state !== 'approving') {
      closeButton.current?.focus()
      return
    }
    const timer = setTimeout(() => setShowProgress(true), 200)
    return () => clearTimeout(timer)
  }, [state])

  async function approve(): Promise<void> {
    if (state !== 'ready' || approving.current) {
      return
    }
    approving.current = true
    onApprovalStarted()
    setApproval('approving')
    try {
      setApproval(
        await callRuntimeRpc<NativeChatSecretUseApproval>(
          target,
          'nativeChatSecret.useApprove',
          address,
          { ...routeOptions, timeoutMs: NATIVE_CHAT_SECRET_COMMAND_TIMEOUT_MS + 15_000 }
        )
      )
    } catch {
      setApproval('unknown')
    } finally {
      approving.current = false
    }
  }

  function close(): void {
    if (approving.current) {
      return
    }
    if (state === 'ready') {
      void callRuntimeRpc(target, 'nativeChatSecret.cancel', address, {
        ...routeOptions,
        timeoutMs: 5_000
      }).catch(() => {})
    }
    onRequestClosed()
  }

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        className="max-h-[calc(100vh-3rem)] grid-rows-[auto_minmax(0,1fr)_auto]"
        data-native-chat-typing-redirect-ignore="true"
        showCloseButton={false}
        onInteractOutside={(event) => event.preventDefault()}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          title.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1}>
            {translate(
              'components.native-chat.secretUse.title',
              'Agent requests to use a credential'
            )}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'components.native-chat.secretUse.description',
              'This program will receive the credential directly. Approve only if you trust the program and its arguments. The agent receives only the result and credential name.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="scrollbar-sleek overflow-y-auto">
          <dl className="grid gap-2">
            <UseDetail label={translate('components.native-chat.secretUse.host', 'Runs on')}>
              <bdi>
                {target.kind === 'local'
                  ? translate('components.native-chat.secretUse.localHost', 'This computer')
                  : (serverName ?? target.environmentId)}
              </bdi>
            </UseDetail>
            <UseDetail
              label={translate('components.native-chat.secretUse.credential', 'Credential')}
            >
              <code>{request.credentialName}</code>
            </UseDetail>
            <UseDetail
              label={translate('components.native-chat.secretUse.reason', 'Agent’s reason')}
            >
              <bdi>{request.reason}</bdi>
            </UseDetail>
            <UseDetail
              label={translate('components.native-chat.secretUse.delivery', 'Pass to program via')}
            >
              {request.delivery.kind === 'stdin'
                ? translate('components.native-chat.secretUse.stdin', 'Standard input')
                : translate(
                    'components.native-chat.secretUse.env',
                    'Environment variable {{name}}',
                    {
                      name: request.delivery.name
                    }
                  )}
            </UseDetail>
            <UseDetail
              label={translate('components.native-chat.secretUse.cwd', 'Working directory')}
            >
              <code dir="ltr" className="whitespace-pre-wrap text-chat-code">
                {JSON.stringify(request.cwd)}
              </code>
            </UseDetail>
            <UseDetail
              label={translate('components.native-chat.secretUse.command', 'Program and arguments')}
            >
              <pre
                dir="ltr"
                className="whitespace-pre-wrap rounded-md border border-border bg-muted p-2 font-mono text-chat-code wrap-anywhere"
              >
                {[request.program, ...request.argv].map((part) => JSON.stringify(part)).join('\n')}
              </pre>
            </UseDetail>
          </dl>
        </div>
        <div className="space-y-3 text-sm">
          <SecretUseFeedback state={state} showProgress={showProgress} />
          <DialogFooter>
            <DialogClose asChild>
              <Button
                type="button"
                ref={closeButton}
                variant="ghost"
                disabled={state === 'approving'}
              >
                {state === 'ready'
                  ? translate('components.native-chat.secretUpload.decline', 'Decline')
                  : translate('components.native-chat.secretUpload.done', 'Done')}
              </Button>
            </DialogClose>
            {state === 'ready' || state === 'approving' ? (
              <Button type="button" disabled={state === 'approving'} onClick={() => void approve()}>
                {translate('components.native-chat.secretUse.approve', 'Allow once')}
              </Button>
            ) : null}
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function UseDetail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 wrap-anywhere text-sm">{children}</dd>
    </div>
  )
}

function SecretUseFeedback({ state, showProgress }: { state: UseState; showProgress: boolean }) {
  switch (state) {
    case 'ready':
      return null
    case 'approving':
      return showProgress ? (
        <p role="status">
          {translate('components.native-chat.secretUse.approving', 'Waiting for the server…')}
        </p>
      ) : null
    case 'succeeded':
      return (
        <p role="status">
          {translate(
            'components.native-chat.secretUse.succeeded',
            'The program completed successfully.'
          )}
        </p>
      )
    case 'failed':
      return (
        <p role="alert" className="text-destructive">
          {translate(
            'components.native-chat.secretUse.failed',
            'The program failed or did not complete in time.'
          )}
        </p>
      )
    case 'missing':
      return (
        <p role="alert" className="text-destructive">
          {translate(
            'components.native-chat.secretUse.missing',
            'The server could not find that credential.'
          )}
        </p>
      )
    case 'unavailable':
      return (
        <p role="alert" className="text-destructive">
          {translate(
            'components.native-chat.secretUse.unavailable',
            'The server could not use that credential.'
          )}
        </p>
      )
    case 'request-ended':
      return (
        <p role="alert" className="text-destructive">
          {translate(
            'components.native-chat.secretUpload.requestEnded',
            'This credential request has ended.'
          )}
        </p>
      )
    case 'insecure-page':
      return (
        <p role="alert" className="text-destructive">
          {translate(
            'components.native-chat.secretUse.insecurePage',
            'Open Orca over HTTPS or use the desktop app to approve this request.'
          )}
        </p>
      )
    case 'unknown':
      return (
        <p role="alert" className="text-destructive">
          {translate(
            'components.native-chat.secretUse.unknown',
            'The result could not be confirmed. Check the server before trying again.'
          )}
        </p>
      )
  }
}
