import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import {
  callAgentLaunch,
  formatAgentLaunch,
  getAgentLaunchCapabilities,
  parseCliAgent,
  readCliAgentLaunch
} from './agent-launch-request'
import {
  getOptionalJsonFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  getRequiredWorktreeSelector,
  resolveCurrentWorktreeSelector
} from '../workspace-selection/workspace-selector'
import {
  ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV,
  readInjectedAgentSessionId
} from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  NATIVE_CHAT_SECRET_COMMAND_TIMEOUT_MS,
  NATIVE_CHAT_SECRET_REQUEST_TIMEOUT_MS,
  type NativeChatSecretReceipt
} from '../../shared/native-chat-secret'
import {
  NativeChatSecretLookup,
  NativeChatSecretUse
} from '../../shared/rpc-contract/native-chat-secret-params'

function secretAgentIdentity(client: HandlerContext['client']) {
  const sessionId = readInjectedAgentSessionId()
  const spawnToken = process.env[ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV]
  if (!sessionId || !spawnToken || client.isRemote) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Run this command from the agent process in the Orca chat that needs the credential.'
    )
  }
  return { sessionId, spawnToken }
}

function printSecretReceipt({ status, credentialName }: NativeChatSecretReceipt, json: boolean) {
  console.log(json ? JSON.stringify({ status, credentialName }) : `${status}: ${credentialName}`)
}

function secretRequestHandler(
  method: 'nativeChatSecret.request' | 'nativeChatSecret.view'
): CommandHandler {
  return async ({ flags, client, json }) => {
    const identity = secretAgentIdentity(client)
    const byAccount = ['host', 'account', 'kind'].some((flag) => flags.has(flag))
    const request = NativeChatSecretLookup.safeParse({
      credentialName: getOptionalStringFlag(flags, 'name'),
      gitAccount: byAccount
        ? {
            host: getRequiredStringFlag(flags, 'host'),
            login: getRequiredStringFlag(flags, 'account'),
            kind: getRequiredStringFlag(flags, 'kind')
          }
        : undefined,
      reason: getRequiredStringFlag(flags, 'reason')
    })
    if (!request.success) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Specify a Git host, account and credential type (token or password), or one known credential name.'
      )
    }
    const result = await client.call<NativeChatSecretReceipt>(
      method,
      { ...identity, ...request.data },
      { timeoutMs: NATIVE_CHAT_SECRET_REQUEST_TIMEOUT_MS + 10_000 }
    )
    printSecretReceipt(result.result, json)
  }
}

export const AGENT_LAUNCH_HANDLERS: Record<string, CommandHandler> = {
  'agent request-secret': secretRequestHandler('nativeChatSecret.request'),
  'agent view-secret': secretRequestHandler('nativeChatSecret.view'),
  'agent use-secret': async ({ flags, client, json }) => {
    const identity = secretAgentIdentity(client)
    const rawArgv = getOptionalJsonFlag(flags, 'argv')
    let argv: unknown = []
    try {
      if (rawArgv !== undefined) {
        argv = JSON.parse(rawArgv)
      }
    } catch {
      throw new RuntimeClientError('invalid_argument', '--argv must be a JSON array of strings.')
    }
    const env = getOptionalStringFlag(flags, 'env')
    const request = NativeChatSecretUse.safeParse({
      credentialName: getRequiredStringFlag(flags, 'name'),
      reason: getRequiredStringFlag(flags, 'reason'),
      program: getRequiredStringFlag(flags, 'program'),
      argv,
      delivery: env === undefined ? { kind: 'stdin' } : { kind: 'env', name: env }
    })
    if (!request.success) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Provide a credential name, a purpose, an absolute executable path, and valid arguments.'
      )
    }
    const result = await client.call<NativeChatSecretReceipt>(
      'nativeChatSecret.use',
      { ...identity, ...request.data },
      {
        timeoutMs:
          NATIVE_CHAT_SECRET_REQUEST_TIMEOUT_MS + NATIVE_CHAT_SECRET_COMMAND_TIMEOUT_MS + 10_000
      }
    )
    printSecretReceipt(result.result, json)
  },
  'agent launch': async ({ flags, client, cwd, json, rawArgs }) => {
    const launch = readCliAgentLaunch(flags, parseCliAgent(getRequiredStringFlag(flags, 'agent')), {
      createsWorktree: false
    })
    if (client.isRemote && !flags.has('worktree')) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Remote agent launch requires --worktree because the client cwd cannot identify a server worktree.'
      )
    }
    const selector = flags.get('worktree')
    const current = selector === undefined || selector === 'active' || selector === 'current'
    const worktree = current
      ? await resolveCurrentWorktreeSelector(cwd, client, { agent: launch.agent })
      : await getRequiredWorktreeSelector(flags, 'worktree', cwd, client)
    const capabilities = await getAgentLaunchCapabilities(client)
    if (!capabilities) {
      if (launch.operationId) {
        throw new RuntimeClientError(
          'agent_session_operation_unknown',
          'This host cannot replay the earlier launch. Return to the original execution host; do not retry without --retry-launch.'
        )
      }
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host cannot start agents from the CLI. Update Orca on the execution host.'
      )
    }
    const result = await callAgentLaunch(
      client,
      launch,
      {
        target: { kind: 'existing', worktree },
        presentation: flags.get('focus') === true ? 'focused' : 'background'
      },
      capabilities,
      rawArgs
    )
    printResult(result, json, formatAgentLaunch)
  }
}
