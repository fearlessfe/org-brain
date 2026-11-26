import { useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useStructuredAgentSessionHostCapability } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import {
  NATIVE_CHAT_SECRET_REQUEST_RUNTIME_CAPABILITY,
  NATIVE_CHAT_SECRET_USE_RUNTIME_CAPABILITY,
  NATIVE_CHAT_SECRET_VIEW_RUNTIME_CAPABILITY,
  type NativeChatSecretRequest
} from '../../../../shared/native-chat-secret'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { SecretUploadDialog } from './NativeChatSecretUpload'
import { NativeChatSecretUseDialog } from './NativeChatSecretUseDialog'
import { NativeChatSecretViewDialog } from './NativeChatSecretViewDialog'

type PendingRequest = { runtimeId: string; request: NativeChatSecretRequest | null }
type ShownRequest = {
  routeKey: string
  runtimeId: string
  request: NativeChatSecretRequest
  ended: boolean
}

export function NativeChatSecretRequestForm({
  target,
  sessionId
}: {
  target: RuntimeClientTarget
  sessionId: string
}) {
  const supported = useStructuredAgentSessionHostCapability(
    target,
    NATIVE_CHAT_SECRET_REQUEST_RUNTIME_CAPABILITY
  )
  const supportsUse = useStructuredAgentSessionHostCapability(
    target,
    NATIVE_CHAT_SECRET_USE_RUNTIME_CAPABILITY
  )
  const supportsView = useStructuredAgentSessionHostCapability(
    target,
    NATIVE_CHAT_SECRET_VIEW_RUNTIME_CAPABILITY
  )
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const environment = useAppStore((state) =>
    state.runtimeEnvironments.find(({ id }) => id === environmentId)
  )
  const revision = environment?.pairingRevision ?? environment?.createdAt
  const routeKey = JSON.stringify([sessionId, environmentId, revision])
  const [pending, setPending] = useState<ShownRequest | null>(null)
  const [useReceipt, setUseReceipt] = useState<ShownRequest | null>(null)
  const [handledId, setHandledId] = useState<string | null>(null)

  useEffect(() => {
    if (!supported || (environmentId !== null && revision === undefined)) {
      return
    }
    const abort = new AbortController()
    const host: RuntimeClientTarget =
      environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId }
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        const result = await callRuntimeRpc<PendingRequest | null>(
          host,
          'nativeChatSecret.pending',
          {
            sessionId,
            ...(supportsView ? { acceptsView: true } : {}),
            ...(supportsUse ? { acceptsUse: true } : {})
          },
          {
            signal: abort.signal,
            expectedEnvironmentPairingRevision: revision,
            skipCompatibilityCheck: true,
            timeoutMs: 5_000
          }
        )
        if (
          !abort.signal.aborted &&
          (environmentId === null || getRuntimeEnvironmentRevision(environmentId) === revision)
        ) {
          const request = result?.request
          setPending((previous) => {
            if (request && result) {
              if (
                previous?.routeKey === routeKey &&
                previous.runtimeId === result.runtimeId &&
                previous.request.id === request.id &&
                !previous.ended
              ) {
                return previous
              }
              return { routeKey, runtimeId: result.runtimeId, request, ended: false }
            }
            // Keep the dialog mounted until its in-flight submit can display its receipt.
            return previous && !previous.ended ? { ...previous, ended: true } : previous
          })
        }
      } catch {
        if (!abort.signal.aborted) {
          setPending((previous) =>
            previous && !previous.ended ? { ...previous, ended: true } : previous
          )
        }
      }
      if (!abort.signal.aborted) {
        timer = setTimeout(() => void refresh(), 1500)
      }
    }
    void refresh()
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [supported, supportsView, supportsUse, environmentId, revision, routeKey, sessionId])

  const shown = useReceipt?.routeKey === routeKey ? useReceipt : supported ? pending : null
  if (!shown || shown.routeKey !== routeKey || shown.request.id === handledId) {
    return null
  }
  if (shown.request.kind === 'view') {
    return (
      <NativeChatSecretViewDialog
        key={JSON.stringify([routeKey, shown.runtimeId, shown.request.id])}
        target={target}
        serverName={environment?.name}
        request={shown.request}
        runtimeId={shown.runtimeId}
        revision={revision}
        ended={shown.ended}
        onRequestClosed={() => setHandledId(shown.request.id)}
      />
    )
  }
  if (shown.request.kind === 'use') {
    return (
      <NativeChatSecretUseDialog
        key={JSON.stringify([shown.runtimeId, shown.request.id])}
        target={target}
        serverName={environment?.name}
        request={shown.request}
        runtimeId={shown.runtimeId}
        revision={revision}
        ended={shown.ended}
        onApprovalStarted={() => setUseReceipt(shown)}
        onRequestClosed={() => {
          setUseReceipt(null)
          setHandledId(shown.request.id)
        }}
      />
    )
  }
  return (
    <SecretUploadDialog
      key={shown.request.id}
      environmentId={environmentId}
      serverName={environment?.name}
      requested={{ ...shown, revision }}
      onRequestClosed={() => setHandledId(shown.request.id)}
    />
  )
}
