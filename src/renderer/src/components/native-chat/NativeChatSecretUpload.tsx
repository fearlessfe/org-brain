import { useEffect, useId, useRef, useState, type ClipboardEvent, type FormEvent } from 'react'
import { KeyRound } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store'
import {
  isNativeChatSecretFilename,
  NATIVE_CHAT_SECRET_MAX_BYTES,
  NATIVE_CHAT_SECRET_MAX_FILENAME_LENGTH,
  NATIVE_CHAT_SECRET_RUNTIME_CAPABILITY,
  type NativeChatSecretRequest,
  type NativeChatSecretUploadResult
} from '../../../../shared/native-chat-secret'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { parseRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { NativeChatGitAccountLabel } from './NativeChatGitAccountLabel'
import { SecretUploadFeedback, type SecretUploadState } from './NativeChatSecretUploadFeedback'
import { selectNativeChatRuntimeEnvironmentId } from './pane/ownership/native-chat-runtime-owner'

export function NativeChatSecretUpload({
  terminalTabId,
  targetPtyId,
  structuredEnvironmentId
}: {
  terminalTabId: string
  targetPtyId: string | null
  structuredEnvironmentId?: string | null
}) {
  const pairedPty = targetPtyId ? parseRemoteRuntimePtyId(targetPtyId) : null
  const environment = useAppStore((state) => {
    const environmentId =
      structuredEnvironmentId === undefined && pairedPty
        ? selectNativeChatRuntimeEnvironmentId(state, terminalTabId)
        : structuredEnvironmentId
    if (!environmentId || (pairedPty?.environmentId && pairedPty.environmentId !== environmentId)) {
      return undefined
    }
    return state.runtimeEnvironments.find((entry) => entry.id === environmentId)
  })
  if (!environment) {
    return null
  }
  return (
    <SecretUploadDialog
      key={JSON.stringify([environment.id, environment.pairingRevision ?? environment.createdAt])}
      environmentId={environment.id}
      serverName={environment.name}
    />
  )
}

export function SecretUploadDialog({
  environmentId,
  serverName,
  requested,
  onRequestClosed
}: {
  environmentId: string | null
  serverName?: string
  requested?: {
    request: NativeChatSecretRequest
    runtimeId: string
    revision?: number
    ended: boolean
  }
  onRequestClosed?: () => void
}) {
  const gitAccount = requested?.request.gitAccount
  const insecurePage = isWebClientLocation() && !window.isSecureContext
  const [formState, setState] = useState<SecretUploadState | null>(() =>
    requested
      ? insecurePage
        ? { kind: 'insecure-page' }
        : { kind: 'ready', runtimeId: requested.runtimeId, revision: requested.revision }
      : null
  )
  const state: SecretUploadState | null =
    requested?.ended && formState?.kind === 'ready' ? { kind: 'request-ended' } : formState
  const [hasMultilineValue, setHasMultilineValue] = useState(false)
  const filenameRef = useRef<HTMLInputElement>(null)
  const secretRef = useRef<HTMLInputElement>(null)
  const multilineValue = useRef<string | null>(null)
  const submitting = useRef(false)
  const requestRef = useRef<object | null>(null)
  const baseId = useId()
  const title = requested
    ? translate('components.native-chat.secretUpload.requestTitle', 'Agent requested a credential')
    : translate('components.native-chat.secretUpload.title', 'Upload secret')
  const target =
    environmentId === null
      ? ({ kind: 'local' } as const)
      : ({ kind: 'environment', environmentId } as const)

  useEffect(
    () => () => {
      requestRef.current = null
      multilineValue.current = null
    },
    []
  )

  async function openDialog(): Promise<void> {
    if (insecurePage) {
      setState({ kind: 'insecure-page' })
      return
    }
    const revision =
      environmentId === null ? undefined : getRuntimeEnvironmentRevision(environmentId)
    if (revision === undefined) {
      setState({ kind: 'unavailable' })
      return
    }
    const request = {}
    requestRef.current = request
    setState({ kind: 'checking' })
    try {
      const status = await callRuntimeRpc<RuntimeStatus>(target, 'status.get', undefined, {
        expectedEnvironmentPairingRevision: revision,
        timeoutMs: 10_000
      })
      if (requestRef.current !== request) {
        return
      }
      if (environmentId === null || getRuntimeEnvironmentRevision(environmentId) !== revision) {
        setState({ kind: 'unavailable' })
        return
      }
      setState(
        status.capabilities?.includes(NATIVE_CHAT_SECRET_RUNTIME_CAPABILITY) && status.runtimeId
          ? { kind: 'ready', runtimeId: status.runtimeId, revision }
          : { kind: 'unsupported' }
      )
    } catch {
      if (requestRef.current === request) {
        setState({ kind: 'unavailable' })
      }
    }
  }

  function clearSecret(): void {
    if (secretRef.current) {
      secretRef.current.value = ''
    }
    multilineValue.current = null
    setHasMultilineValue(false)
  }

  function closeDialog(): void {
    if (submitting.current) {
      return
    }
    requestRef.current = null
    clearSecret()
    if (requested) {
      if (state?.kind !== 'saved' && !requested.ended && !insecurePage) {
        void callRuntimeRpc(
          target,
          'nativeChatSecret.cancel',
          {
            id: requested.request.id,
            sessionId: requested.request.sessionId,
            expectedRuntimeId: requested.runtimeId
          },
          {
            expectedEnvironmentPairingRevision: requested.revision,
            expectedEnvironmentRuntimeId: requested.runtimeId,
            skipCompatibilityCheck: true,
            timeoutMs: 5_000
          }
        ).catch(() => {})
      }
      onRequestClosed?.()
    }
    setState(null)
  }

  function pasteSecret(event: ClipboardEvent<HTMLInputElement>): void {
    const pasted = event.clipboardData.getData('text/plain')
    if (state?.kind !== 'ready') {
      event.preventDefault()
      return
    }
    const multiline = /[\r\n]/.test(pasted)
    const { value, selectionStart, selectionEnd } = event.currentTarget
    const nextValue = multiline
      ? pasted
      : value.slice(0, selectionStart ?? 0) + pasted + value.slice(selectionEnd ?? value.length)
    if (new TextEncoder().encode(nextValue).byteLength > NATIVE_CHAT_SECRET_MAX_BYTES) {
      event.preventDefault()
      setState({ ...state, error: 'value' })
      return
    }
    if (!multiline) {
      return
    }
    // Native password fields strip line breaks, so keep pasted PEM text outside the DOM.
    event.preventDefault()
    event.currentTarget.value = ''
    multilineValue.current = pasted
    setHasMultilineValue(true)
    setState({ ...state, error: undefined })
  }

  async function upload(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (submitting.current || state?.kind !== 'ready' || !secretRef.current) {
      return
    }
    const filename = requested?.request.credentialName ?? filenameRef.current?.value ?? ''
    if (!isNativeChatSecretFilename(filename)) {
      setState({ ...state, error: 'filename' })
      filenameRef.current?.focus()
      return
    }
    const value = multilineValue.current ?? secretRef.current.value
    if (!value || new TextEncoder().encode(value).byteLength > NATIVE_CHAT_SECRET_MAX_BYTES) {
      setState({ ...state, error: 'value' })
      secretRef.current.focus()
      return
    }
    clearSecret()
    if (environmentId !== null && getRuntimeEnvironmentRevision(environmentId) !== state.revision) {
      setState({ kind: 'unavailable' })
      return
    }
    submitting.current = true
    setState({ kind: 'uploading' })
    try {
      const result = await callRuntimeRpc<NativeChatSecretUploadResult>(
        target,
        'nativeChatSecret.upload',
        {
          expectedRuntimeId: state.runtimeId,
          filename,
          value,
          ...(requested
            ? { request: { id: requested.request.id, sessionId: requested.request.sessionId } }
            : {})
        },
        {
          expectedEnvironmentPairingRevision: state.revision,
          expectedEnvironmentRuntimeId: state.runtimeId,
          skipCompatibilityCheck: true,
          timeoutMs: 15_000
        }
      )
      setState(
        result.kind === 'saved'
          ? result
          : result.kind === 'host-changed'
            ? { kind: 'unavailable' }
            : result.kind === 'request-ended'
              ? { kind: 'request-ended' }
              : { ...state, error: result.kind }
      )
    } catch {
      setState({ ...state, error: 'unknown' })
    } finally {
      submitting.current = false
    }
  }

  const uploading = state?.kind === 'uploading'
  return (
    <Dialog
      open={state !== null}
      onOpenChange={(open) => (open ? void openDialog() : closeDialog())}
    >
      {requested ? null : (
        <Tooltip>
          <TooltipTrigger asChild>
            <DialogTrigger asChild>
              <Button type="button" size="icon-sm" variant="ghost" aria-label={title}>
                <KeyRound className="size-4" />
              </Button>
            </DialogTrigger>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {title}
          </TooltipContent>
        </Tooltip>
      )}
      <DialogContent
        data-native-chat-typing-redirect-ignore="true"
        showCloseButton={!uploading}
        onInteractOutside={(event) => event.preventDefault()}
        onPaste={(event) => event.stopPropagation()}
        onDrop={(event) => {
          event.preventDefault()
          event.stopPropagation()
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {serverName
              ? translate(
                  'components.native-chat.secretUpload.destination',
                  'Send to {{server}} over an encrypted connection. Orca saves a private plaintext file in the server’s chat-secrets folder and keeps the value out of the conversation.',
                  { server: serverName }
                )
              : translate(
                  'components.native-chat.secretUpload.localDestination',
                  'Orca saves a private plaintext file on this computer and keeps the value out of the conversation.'
                )}
          </DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" autoComplete="off" onSubmit={(event) => void upload(event)}>
          {requested ? <p className="wrap-break-word text-sm">{requested.request.reason}</p> : null}
          {state?.kind === 'ready' || uploading ? (
            <>
              {gitAccount ? (
                <NativeChatGitAccountLabel account={gitAccount} />
              ) : (
                <div className="grid gap-2">
                  <Label htmlFor={`${baseId}-filename`}>
                    {translate('components.native-chat.secretUpload.filename', 'Filename')}
                  </Label>
                  <Input
                    id={`${baseId}-filename`}
                    ref={filenameRef}
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={NATIVE_CHAT_SECRET_MAX_FILENAME_LENGTH}
                    defaultValue={requested?.request.credentialName}
                    readOnly={requested !== undefined}
                    disabled={uploading}
                    aria-invalid={state.kind === 'ready' && state.error === 'filename'}
                    required
                  />
                </div>
              )}
              <div className="grid gap-2">
                <Label htmlFor={`${baseId}-value`}>
                  {translate('components.native-chat.secretUpload.value', 'Secret value')}
                </Label>
                <Input
                  type="password"
                  id={`${baseId}-value`}
                  ref={secretRef}
                  autoComplete="new-password"
                  autoCapitalize="none"
                  data-1p-ignore
                  data-lpignore="true"
                  data-bwignore
                  spellCheck={false}
                  maxLength={NATIVE_CHAT_SECRET_MAX_BYTES}
                  disabled={uploading || hasMultilineValue}
                  aria-invalid={state.kind === 'ready' && state.error === 'value'}
                  onPaste={pasteSecret}
                  onCopy={(event) => event.preventDefault()}
                  onCut={(event) => event.preventDefault()}
                  required={!hasMultilineValue}
                />
                {hasMultilineValue ? (
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <span role="status">
                      {translate(
                        'components.native-chat.secretUpload.multiline',
                        'Multi-line secret pasted'
                      )}
                    </span>
                    <Button type="button" size="sm" variant="ghost" onClick={clearSecret}>
                      {translate('components.native-chat.secretUpload.clear', 'Clear')}
                    </Button>
                  </div>
                ) : null}
              </div>
            </>
          ) : null}
          <SecretUploadFeedback state={state} accountCredential={Boolean(gitAccount)} />
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="secondary" disabled={uploading}>
                {state?.kind === 'saved'
                  ? translate('components.native-chat.secretUpload.done', 'Done')
                  : requested && state?.kind === 'ready'
                    ? translate('components.native-chat.secretUpload.decline', 'Decline')
                    : translate('components.native-chat.secretUpload.cancel', 'Cancel')}
              </Button>
            </DialogClose>
            {state?.kind === 'ready' || uploading ? (
              <Button type="submit" disabled={uploading}>
                {uploading
                  ? translate('components.native-chat.secretUpload.uploading', 'Uploading…')
                  : translate('components.native-chat.secretUpload.title', 'Upload secret')}
              </Button>
            ) : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
