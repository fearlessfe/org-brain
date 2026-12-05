import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { NativeChatSecretReceipt } from '../../shared/native-chat-secret'
import {
  NativeChatSecretLookup,
  NativeChatSecretUse
} from '../../shared/rpc-contract/native-chat-secret-params'
import { resolveChatCredential } from '../native-chat/native-chat-git-account'
import { requestNativeChatSecret } from '../native-chat/native-chat-secret-requests'
import { liveSecretRequestSession } from '../native-chat/native-chat-secret-session'
import { requestNativeChatSecretUse } from '../native-chat/native-chat-secret-use-request'
import type { CodexAppServerServerRequest } from './app-server/codex-app-server-connection-types'
import { CODEX_DYNAMIC_TOOL_CALL_METHOD } from './structured/prompts/codex-server-request-disposition'
import type { CodexSession } from './structured/session-lifecycle/codex-structured-session-state'

let lookupInputSchema: ReturnType<typeof NativeChatSecretLookup.toJSONSchema> | undefined
let useInputSchema: ReturnType<typeof NativeChatSecretUse.toJSONSchema> | undefined

export const CODEX_SECURE_INPUT_TOOL = {
  type: 'function',
  name: 'orca_request_secret',
  description:
    'Open a secure input form in the current Orca conversation when you need an API key, token, or private key. For a Git account, use gitAccount (host, login and token or password) inferred from the conversation. Ask only for missing account details. Never ask for a storage name. For other credentials use credentialName. Wait for the submission result. Keep credential values out of chat and tool arguments.',
  get inputSchema() {
    return (lookupInputSchema ??= z.toJSONSchema(NativeChatSecretLookup))
  }
} as const

export const CODEX_SECRET_USE_TOOL = {
  type: 'function',
  name: 'orca_use_secret',
  description:
    'Use a saved credential by name on the current Orca server. Request user approval for one trusted executable using its absolute path, arguments, and credential delivery method. The program receives the credential on stdin or in the named environment variable. The tool returns only status and credential name. Keep credential values out of all arguments.',
  get inputSchema() {
    return (useInputSchema ??= z.toJSONSchema(NativeChatSecretUse))
  }
} as const

export const CODEX_SECRET_VIEW_TOOL = {
  type: 'function',
  name: 'orca_view_secret',
  description:
    'When the user asks to see a saved credential, open their private viewer. For a Git account, use gitAccount from the conversation or known repository context. Ask about the Git host, login or credential type only when ambiguous. Use credentialName for a known named credential. Never ask the user for an internal name. The user chooses whether to reveal it. The tool returns only status and name.',
  get inputSchema() {
    return (lookupInputSchema ??= z.toJSONSchema(NativeChatSecretLookup))
  }
} as const

const ToolCall = lazyZodSchema(() =>
  z.object({
    threadId: z.string().min(1),
    turnId: z.string().min(1),
    namespace: z.null().optional(),
    arguments: z.unknown()
  })
)

type SecretSession = Pick<
  CodexSession,
  'activeTurnIds' | 'abortedTurnIds' | 'threadId' | 'ended' | 'orcaClose' | 'fence'
> & {
  connection: Pick<CodexSession['connection'], 'closed' | 'respond'>
}

const pending = new WeakMap<
  SecretSession,
  { turnId: string; requestId: number | string; controller: AbortController }
>()

export function cancelCodexSecureInput(session: SecretSession, turnId?: string): void {
  const request = pending.get(session)
  if (request && (turnId === undefined || request.turnId === turnId)) {
    request.controller.abort()
  }
}

export function observeCodexSecureInputResolution(session: SecretSession, params: unknown): void {
  const request = pending.get(session)
  if (
    request &&
    typeof params === 'object' &&
    params !== null &&
    'threadId' in params &&
    params.threadId === session.threadId &&
    'requestId' in params &&
    params.requestId === request.requestId
  ) {
    pending.delete(session)
    request.controller.abort()
  }
}

export function handleCodexSecureInput(
  sessionId: string,
  session: SecretSession,
  request: CodexAppServerServerRequest
): boolean {
  const params = request.params
  if (
    request.method !== CODEX_DYNAMIC_TOOL_CALL_METHOD ||
    typeof params !== 'object' ||
    params === null ||
    !('tool' in params) ||
    (params.tool !== CODEX_SECURE_INPUT_TOOL.name &&
      params.tool !== CODEX_SECRET_USE_TOOL.name &&
      params.tool !== CODEX_SECRET_VIEW_TOOL.name)
  ) {
    return false
  }
  const parsed = ToolCall.safeParse(params)
  if (!parsed.success) {
    session.connection.respond(request.id, { contentItems: [], success: false })
    return true
  }
  const details =
    params.tool === CODEX_SECRET_USE_TOOL.name
      ? ({ kind: 'use', result: NativeChatSecretUse.safeParse(parsed.data.arguments) } as const)
      : ({
          kind: params.tool === CODEX_SECRET_VIEW_TOOL.name ? 'view' : 'upload',
          result: NativeChatSecretLookup.safeParse(parsed.data.arguments)
        } as const)
  if (!details.result.success) {
    session.connection.respond(request.id, { contentItems: [], success: false })
    return true
  }
  const { threadId, turnId } = parsed.data
  const credential =
    details.kind === 'use' ? details.result.data : resolveChatCredential(details.result.data)
  const { credentialName } = credential
  const reply = (receipt: NativeChatSecretReceipt): void => {
    if (!session.connection.closed && !session.ended) {
      session.connection.respond(request.id, {
        contentItems: [{ type: 'inputText', text: JSON.stringify(receipt) }],
        success: receipt.status === 'submitted' || receipt.status === 'succeeded'
      })
    }
  }
  const isCurrent = (): boolean =>
    threadId === session.threadId &&
    session.activeTurnIds?.has(turnId) === true &&
    session.abortedTurnIds?.has(turnId) !== true &&
    !session.ended &&
    !session.orcaClose &&
    !session.connection.closed &&
    liveSecretRequestSession(sessionId)?.runtimeFence === session.fence

  if (!isCurrent()) {
    reply({ status: 'unavailable', credentialName })
    return true
  }
  if (pending.has(session)) {
    reply({ status: 'busy', credentialName })
    return true
  }
  const work = { turnId, requestId: request.id, controller: new AbortController() }
  pending.set(session, work)
  const settle = (receipt: NativeChatSecretReceipt): void => {
    if (pending.get(session) === work) {
      pending.delete(session)
      reply(receipt)
    }
  }
  const pendingReceipt =
    details.kind === 'use'
      ? requestNativeChatSecretUse(
          sessionId,
          details.result.data,
          isCurrent,
          work.controller.signal
        )
      : requestNativeChatSecret(
          {
            sessionId,
            kind: details.kind === 'view' ? 'view' : undefined,
            ...credential
          },
          isCurrent,
          work.controller.signal
        )
  void pendingReceipt.then(settle, () => settle({ status: 'unavailable', credentialName }))
  return true
}
