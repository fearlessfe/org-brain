import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import type {
  NativeChatSecretReceipt,
  NativeChatSecretViewResult,
  NativeChatSecretUploadResult
} from '../../../../shared/native-chat-secret'
import {
  NativeChatSecretRequestCancel,
  NativeChatSecretRequestRead,
  NativeChatSecretRequestStart,
  NativeChatSecretUpload,
  NativeChatSecretUseStart
} from '../../../../shared/rpc-contract/native-chat-secret-params'
import { resolveChatCredential } from '../../../native-chat/native-chat-git-account'
import { saveNativeChatSecretFile } from '../../../native-chat/native-chat-secret-file'
import {
  approveNativeChatSecretUse,
  cancelNativeChatSecretRequest,
  readNativeChatSecretRequest,
  revealNativeChatSecretRequest,
  requestNativeChatSecret,
  submitNativeChatSecretRequest
} from '../../../native-chat/native-chat-secret-requests'
import { liveSecretRequestSession } from '../../../native-chat/native-chat-secret-session'
import { requestNativeChatSecretUse } from '../../../native-chat/native-chat-secret-use-request'
import {
  readNativeChatSecret,
  runNativeChatSecretCommand
} from '../../../native-chat/native-chat-secret-use'
import { defineMethod, type RpcContext } from '../core'

function pairedRuntimeClient(ctx: RpcContext): boolean {
  return ctx.clientKind === 'runtime' && ctx.caller?.kind === 'paired-device' && !ctx.caller.agent
}

function secretRequestClient(ctx: RpcContext): boolean {
  return ctx.caller?.kind === 'desktop' || pairedRuntimeClient(ctx)
}

function currentSecretAgent(ctx: RpcContext, sessionId: string, spawnToken: string) {
  const lease = ctx.caller?.kind === 'local-cli' ? liveSecretRequestSession(sessionId) : null
  if (lease?.ownerProcess?.spawnToken !== spawnToken) {
    return null
  }
  return () => {
    const current = liveSecretRequestSession(sessionId)
    return (
      current?.runtimeFence === lease.runtimeFence &&
      current.ownerProcess?.spawnToken === spawnToken
    )
  }
}

export const NATIVE_CHAT_SECRET_METHODS = [
  defineMethod({
    name: 'nativeChatSecret.request',
    permission: 'workspace',
    share: 'not-shared',
    params: NativeChatSecretRequestStart,
    handler: async (
      { sessionId, spawnToken, ...selector },
      ctx
    ): Promise<NativeChatSecretReceipt> => {
      const details = resolveChatCredential(selector)
      const isCurrent = currentSecretAgent(ctx, sessionId, spawnToken)
      if (!isCurrent) {
        return { status: 'unavailable', credentialName: details.credentialName }
      }
      return requestNativeChatSecret({ sessionId, ...details }, isCurrent, ctx.signal)
    }
  }),
  defineMethod({
    name: 'nativeChatSecret.view',
    permission: 'workspace',
    share: 'not-shared',
    params: NativeChatSecretRequestStart,
    handler: async (
      { sessionId, spawnToken, ...selector },
      ctx
    ): Promise<NativeChatSecretReceipt> => {
      const details = resolveChatCredential(selector)
      const isCurrent = currentSecretAgent(ctx, sessionId, spawnToken)
      return isCurrent
        ? requestNativeChatSecret({ kind: 'view', sessionId, ...details }, isCurrent, ctx.signal)
        : { status: 'unavailable', credentialName: details.credentialName }
    }
  }),
  defineMethod({
    name: 'nativeChatSecret.viewApprove',
    permission: 'workspace',
    share: 'not-shared',
    params: NativeChatSecretRequestCancel,
    handler: async (params, ctx): Promise<NativeChatSecretViewResult> => {
      if (!secretRequestClient(ctx) || ctx.runtime.getRuntimeId() !== params.expectedRuntimeId) {
        return { kind: 'unavailable' }
      }
      return revealNativeChatSecretRequest(
        params,
        (name) => readNativeChatSecret(getAppEnvironment().getPath('userData'), name),
        ctx.signal
      )
    }
  }),
  defineMethod({
    name: 'nativeChatSecret.use',
    permission: 'workspace',
    share: 'not-shared',
    params: NativeChatSecretUseStart,
    handler: async (
      { sessionId, spawnToken, ...details },
      ctx
    ): Promise<NativeChatSecretReceipt> => {
      const isCurrent = currentSecretAgent(ctx, sessionId, spawnToken)
      return isCurrent
        ? requestNativeChatSecretUse(sessionId, details, isCurrent, ctx.signal)
        : { status: 'unavailable', credentialName: details.credentialName }
    }
  }),
  defineMethod({
    name: 'nativeChatSecret.useApprove',
    permission: 'workspace',
    share: 'not-shared',
    params: NativeChatSecretRequestCancel,
    handler: (params, ctx) => {
      if (!secretRequestClient(ctx) || ctx.runtime.getRuntimeId() !== params.expectedRuntimeId) {
        return 'unavailable'
      }
      return approveNativeChatSecretUse(params, (request, signal, isCurrent) =>
        runNativeChatSecretCommand({
          ...request,
          userDataPath: getAppEnvironment().getPath('userData'),
          signal: ctx.signal ? AbortSignal.any([signal, ctx.signal]) : signal,
          isCurrent
        })
      )
    }
  }),
  defineMethod({
    name: 'nativeChatSecret.pending',
    permission: 'workspace',
    share: 'not-shared',
    params: NativeChatSecretRequestRead,
    handler: ({ sessionId, acceptsUse, acceptsView }, ctx) => {
      if (!secretRequestClient(ctx)) {
        return null
      }
      const request = readNativeChatSecretRequest(sessionId)
      return {
        runtimeId: ctx.runtime.getRuntimeId(),
        request:
          (request?.kind === 'use' && !acceptsUse) || (request?.kind === 'view' && !acceptsView)
            ? null
            : request
      }
    }
  }),
  defineMethod({
    name: 'nativeChatSecret.cancel',
    permission: 'workspace',
    share: 'not-shared',
    params: NativeChatSecretRequestCancel,
    handler: (params, ctx) => {
      if (secretRequestClient(ctx) && ctx.runtime.getRuntimeId() === params.expectedRuntimeId) {
        cancelNativeChatSecretRequest(params)
      }
      return null
    }
  }),
  defineMethod({
    name: 'nativeChatSecret.upload',
    permission: 'workspace',
    share: 'not-shared',
    params: NativeChatSecretUpload,
    handler: async (params, ctx): Promise<NativeChatSecretUploadResult> => {
      if (!(params.request ? secretRequestClient(ctx) : pairedRuntimeClient(ctx))) {
        return { kind: 'failed' }
      }
      if (ctx.runtime.getRuntimeId() !== params.expectedRuntimeId) {
        return { kind: 'host-changed' }
      }
      const write = (shouldPublish?: () => boolean) =>
        saveNativeChatSecretFile(
          getAppEnvironment().getPath('userData'),
          params.filename,
          params.value,
          ctx.signal,
          shouldPublish
        )
      return params.request
        ? submitNativeChatSecretRequest(params.request, params.filename, write)
        : write()
    }
  })
]
