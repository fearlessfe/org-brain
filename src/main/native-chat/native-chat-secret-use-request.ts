import { realpath } from 'node:fs/promises'
import type { z } from 'zod'
import type { NativeChatSecretReceipt } from '../../shared/native-chat-secret'
import type { NativeChatSecretUse } from '../../shared/rpc-contract/native-chat-secret-params'
import { agentSessionPinnedLaunchDirectory } from '../runtime/agent-session/records/agent-session-record-launch-directory'
import { getStructuredAgentSessionHost } from './agent-session-wire/host/structured-agent-session-registry'
import { requestNativeChatSecret } from './native-chat-secret-requests'
import { liveSecretSessionRecord } from './native-chat-secret-session'
import { resolveNativeChatSecretCommand } from './native-chat-secret-use'

export async function requestNativeChatSecretUse(
  sessionId: string,
  details: z.infer<typeof NativeChatSecretUse>,
  isCurrent: () => boolean,
  signal?: AbortSignal
): Promise<NativeChatSecretReceipt> {
  const unavailable = { status: 'unavailable', credentialName: details.credentialName } as const
  if (!isCurrent() || signal?.aborted) {
    return unavailable
  }
  let cwd: string
  let program: string | null
  try {
    const record = liveSecretSessionRecord(sessionId)
    const resolveWorkspacePath = getStructuredAgentSessionHost()?.deps.resolveWorkspacePath
    if (!record || !resolveWorkspacePath) {
      return unavailable
    }
    cwd = await realpath(
      agentSessionPinnedLaunchDirectory(record) ??
        (await resolveWorkspacePath(record.location.workspaceId))
    )
    program = await resolveNativeChatSecretCommand(details.program, cwd)
  } catch {
    return unavailable
  }
  // The renderer shows these paths verbatim. Control characters can conceal the actual target.
  if (!program || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(program + cwd)) {
    return unavailable
  }
  return requestNativeChatSecret(
    { ...details, kind: 'use', sessionId, program, cwd },
    isCurrent,
    signal
  )
}
