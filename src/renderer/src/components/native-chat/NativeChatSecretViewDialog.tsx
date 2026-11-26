import { useEffect, useRef, useState } from 'react'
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
import type {
  NativeChatSecretRequest,
  NativeChatSecretViewResult
} from '../../../../shared/native-chat-secret'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

import { NativeChatGitAccountLabel } from './NativeChatGitAccountLabel'

export function NativeChatSecretViewDialog({
  target,
  serverName,
  request,
  runtimeId,
  revision,
  ended,
  onRequestClosed
}: {
  target: RuntimeClientTarget
  serverName?: string
  request: Extract<NativeChatSecretRequest, { kind: 'view' }>
  runtimeId: string
  revision?: number
  ended: boolean
  onRequestClosed: () => void
}) {
  const [state, setState] = useState<
    'ready' | 'loading' | 'hidden' | NativeChatSecretViewResult['kind']
  >('ready')
  const output = useRef<HTMLPreElement>(null)
  const attempt = useRef<AbortController | null>(null)
  const insecure = isWebClientLocation() && !window.isSecureContext
  const canReveal = state === 'ready' && !ended && !insecure
  const address = { id: request.id, sessionId: request.sessionId, expectedRuntimeId: runtimeId }
  const options = {
    expectedEnvironmentPairingRevision: revision,
    expectedEnvironmentRuntimeId: runtimeId,
    skipCompatibilityCheck: true,
    timeoutMs: 10_000
  }

  function clear(): void {
    attempt.current?.abort()
    attempt.current = null
    if (output.current) {
      output.current.textContent = ''
    }
  }

  function hide(): void {
    if (attempt.current) {
      clear()
      setState('hidden')
    }
  }

  useEffect(() => {
    const visibilityChanged = () => {
      if (document.hidden) {
        hide()
      }
    }
    window.addEventListener('blur', hide)
    document.addEventListener('visibilitychange', visibilityChanged)
    return () => {
      window.removeEventListener('blur', hide)
      document.removeEventListener('visibilitychange', visibilityChanged)
      clear()
    }
  }, [])

  useEffect(() => {
    if (state !== 'revealed') {
      return
    }
    const timer = setTimeout(hide, 30_000)
    return () => clearTimeout(timer)
  }, [state])

  async function reveal(): Promise<void> {
    if (!canReveal || attempt.current) {
      return
    }
    const controller = new AbortController()
    attempt.current = controller
    setState('loading')
    try {
      const result = await callRuntimeRpc<NativeChatSecretViewResult>(
        target,
        'nativeChatSecret.viewApprove',
        address,
        { ...options, signal: controller.signal }
      )
      if (controller.signal.aborted || !output.current) {
        return
      }
      if (result.kind === 'revealed') {
        output.current.textContent = result.value
      } else {
        attempt.current = null
      }
      setState(result.kind)
    } catch {
      if (!controller.signal.aborted) {
        attempt.current = null
        setState('unavailable')
      }
    }
  }

  function close(): void {
    clear()
    if (!ended && !insecure) {
      void callRuntimeRpc(target, 'nativeChatSecret.cancel', address, options).catch(() => {})
    }
    onRequestClosed()
  }

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent showCloseButton={false} data-native-chat-typing-redirect-ignore="true">
        <DialogHeader>
          <DialogTitle>
            {translate('components.native-chat.secretView.title', 'View saved credential')}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'components.native-chat.secretView.description',
              'The value appears here for 30 seconds and is hidden when you leave the window.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-1 text-sm">
          <span className="text-xs text-muted-foreground">
            {target.kind === 'local'
              ? translate('components.native-chat.secretUse.localHost', 'This computer')
              : (serverName ?? target.environmentId)}
          </span>
          {request.gitAccount ? (
            <NativeChatGitAccountLabel account={request.gitAccount} />
          ) : (
            <code className="wrap-anywhere">{request.credentialName}</code>
          )}
          <bdi className="wrap-anywhere">{request.reason}</bdi>
        </div>
        <pre
          ref={output}
          hidden={state !== 'revealed'}
          dir="ltr"
          className="scrollbar-sleek max-h-48 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-muted p-2 font-mono text-chat-code wrap-anywhere"
        />
        {state === 'missing' ? (
          <p role="alert">
            {translate(
              'components.native-chat.secretUse.missing',
              'The server could not find that credential.'
            )}
          </p>
        ) : null}
        {state === 'unavailable' || insecure ? (
          <p role="alert">
            {translate(
              'components.native-chat.secretView.unavailable',
              'The credential cannot be displayed securely here.'
            )}
          </p>
        ) : null}
        {state === 'request-ended' || (state === 'ready' && ended) ? (
          <p role="status">
            {translate(
              'components.native-chat.secretUpload.requestEnded',
              'This credential request has ended.'
            )}
          </p>
        ) : null}
        {state === 'hidden' ? (
          <p role="status">
            {translate('components.native-chat.secretView.hidden', 'Credential hidden.')}
          </p>
        ) : null}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="ghost">
              {translate('components.native-chat.secretView.close', 'Close')}
            </Button>
          </DialogClose>
          {canReveal || state === 'loading' ? (
            <Button type="button" disabled={!canReveal} onClick={() => void reveal()}>
              {translate('components.native-chat.secretView.reveal', 'Show credential')}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
